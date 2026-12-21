import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

const runtime=await build({configFile:false,logLevel:'error',plugins:[{
  name:'project-runtime-test',enforce:'pre',resolveId(name){
    if(name==='runtime-test')return '\0entry'
    if(name==='@tauri-apps/api/core')return '\0ipc'
  },
  load(id){
    if(id==='\0entry')return 'export {assetDiagnosis} from "/src/chat/assetDiagnosis.ts";export {statementExcerpt} from "/src/chat/changeSet.ts";export * from "/src/chat/executionPlan.ts";export * from "/src/chat/execution.ts";export * from "/src/chat/projectWork.ts";export * from "/src/chat/workflowCheck.ts"'
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(name,packet)=>globalThis.projectRuntimeTest(name,packet.message)'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'runtime-test',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {assetDiagnosis,statementExcerpt,deliveryOnMiss,interactionCall,missedResponseHint,parseExecution,splitChecks,launchOptions,repairTargets,workflowEvidence,resumable,createProject,diagnosticSignature}=await import(
  'data:text/javascript;base64,'+Buffer.from(runtime.output[0].code).toString('base64'))
const step=(action,target='',value='')=>({action,target,value})
const command=['python','main.py']
const plan={kind:'server',usesModel:false,command,
  steps:[step('fill','#value','North'),step('click','Save'),step('see','North'),step('restart'),
    step('see','North'),step('click','Remove'),step('gone','North')]}
test('a restart is anchored to a value entered and observed on the first process',()=>{
  const ok=parseExecution(plan)
  const [before,after]=splitChecks(ok)
  assert.equal(before.steps.length,3)
  assert.equal(after.steps[0].target,'North')
  for(const index of [0,2,4]){
    const broken=structuredClone(plan)
    broken.steps[index]=index===0?step('fill','#value','Other'):step('see','Other')
    assert.throws(()=>parseExecution(broken))
  }
  assert.throws(()=>parseExecution({...plan,kind:'static'}))
  assert.throws(()=>parseExecution({...plan,steps:[...plan.steps,step('restart')]}))
})
test('one process, a launch failure, or checking a different value cannot prove a restart',()=>{
  const launch={action:'launch',command,ok:true,exitCode:0,elapsedMs:3}
  const view=part=>({action:'browser',command:[],ok:true,elapsedMs:4,assertions:1,
    steps:part.steps.map(({action,target})=>({action,target,ok:true}))})
  const [a,b]=splitChecks(plan)
  const group=[launch,view(a),{action:'restart',ok:true,stored:1,command:[],elapsedMs:2},launch,view(b)]
  const confirmed=receipts=>workflowEvidence({ok:true,issue:'',progress:10,modelCalls:0},plan,receipts,[]).ok
  assert.ok(confirmed(group))
  for(const i of [0,1,2,3,4])assert.equal(confirmed(group.filter((_,j)=>j!==i)),false)
  const corrupt=structuredClone(group)
  corrupt.at(-1).steps[0].target='Different'
  assert.equal(confirmed(corrupt),false)
  group[2].stored=0
  assert.equal(confirmed(group),false)
})
test('the launcher uses explicit command ports without changing the command or broadening scope',()=>{
  assert.deepEqual(launchOptions(command),{})
  assert.deepEqual(launchOptions([...command,'--port=8141']),{port:8141})
  assert.deepEqual(launchOptions([...command,'--port','9012']),{port:9012})
  for(const args of [['-p','80'],['--port=66536'],['--port'],['--port=7000','--port=7001']])
    assert.throws(()=>launchOptions([...command,...args]))
})
test('diagnostics prioritize the project file at the deepest application frame',()=>{
  const files={'requirements.txt':'','main.py':'','views.html':'','a/serve.py':''}
  const stack='File "./main.py", line 9\nFile "./a/serve.py", line 13\nFile "/opt/lib/tool.py", line 4\nKeyError'
  assert.equal(repairTargets(files,stack,{execution:plan})[0],'a/serve.py')
})
test('only a direct continuation of an unbranched local model task resumes a checkpoint',()=>{
  const filePlan={summary:'Keep data',execution:plan,files:[{path:'main.py',purpose:'serve'}]}
  const saved={role:'assistant',state:'stopped',filePlan,draftFiles:{'main.py':'data'},model:'m'}
  const c={model:'m',messages:[{role:'user',content:'Make a record'},saved,{role:'user',content:'Continue'}]}
  assert.ok(resumable(c))
  assert.equal(resumable({...c,origin:'other'}),false)
  assert.equal(resumable({...c,model:'other'}),false)
  assert.equal(resumable({...c,messages:[...c.messages.slice(0,2),{role:'user',content:'Explain this'}]}),false)
})

// Exercise the actual recovery loop with scripted worker responses and
// isolated desktop receipts. No commands or local inference are started.
async function recover(t,{files,valid=()=>true,replies,results=[],mode='auto',launch=false,packages=[],installResults=[],contracts}){
  const actions=[],checks=[],diagnostics=[],checkpoints=[],calls=[],installs=[],prompts=[]
  let evidence
  globalThis.projectRuntimeTest=(name,q)=>{
    if(name==='infer'&&q.op==='models')return {models:['m']}
    assert.equal(name,'studio')
    if(q.op==='runtime_end')return {}
    assert.equal(q.op,'execute')
    const receipt={ok:true,output:'',exitCode:0,elapsedMs:1}
    if(q.action==='discover')return {...receipt,tools:{},packages}
    if(q.action==='install'){
      installs.push(q.files)
      return {...receipt,...installResults[installs.length-1]}
    }
    assert.equal(q.action,launch?'launch':'run')
    actions.push(q.files)
    return {...receipt,...results[actions.length-1]}
  }
  t.after(()=>{delete globalThis.projectRuntimeTest})
  const filePlan={summary:'Check',execution:launch?plan:{kind:'command',command,usesModel:false,steps:[]},
    files:Object.keys(files).map(path=>({path,purpose:'local task'}))}
  const prior={role:'assistant',state:'stopped',model:'m',draftFiles:files,filePlan}
  const messages=[{role:'user',content:'Check'},prior,{role:'user',content:'Continue'}]
  const check=async files=>{
    checks.push(files)
    const ok=valid(files)
    return {ok,kind:'syntax',syntax:1,tests:0,errors:ok?[]:['main.py: invalid syntax'],contracts}
  }
  const work={signal:new AbortController().signal,ui:en=>en,phase(){},
    checkpoint:async files=>{checkpoints.push(files)},diagnostic:s=>diagnostics.push(s),evidence:e=>{evidence=e},
    call:async (purpose,prompt)=>{
      const data=prompt.at(-1).content
      prompts.push(data)
      const path=/\nTarget \{"path":"([^"]+)"/.exec(data)?.[1]
      calls.push([purpose,path])
      const out=replies[calls.length-1]
      if(out===undefined)throw Error('worker_unexpected')
      return typeof out==='string'?out:JSON.stringify(out)
    }}
  const built=await createProject({model:'m',policy:mode,messages},messages,work,check,()=>{})
  return {...built,calls,evidence,actions,checks,diagnostics,checkpoints,installs,prompts}
}

const edit=(find,content)=>({edits:[{find,content}]})
const redirect=path=>({path,purpose:'Recheck the source'})
const large='א'.repeat(4700) // exceeds the excerpt in bytes but not characters

test('a spent large file cannot hide a second viable file after a replan',async t=>{
  const files={'main.py':large,'other.py':'old'}
  const r=await recover(t,{files,valid:f=>f['other.py']==='fixed',
    replies:[edit('absent','unused'),redirect('other.py'),'still broken',edit('old','fixed')]})
  assert.deepEqual(r.calls,[['project_patch','main.py'],['project_replan',undefined],
    ['project_file','other.py'],['project_patch','other.py']])
  assert.equal(r.result.stage,'verified')
  assert.equal(r.files['main.py'],large)
  assert.ok(r.diagnostics.some(d=>d.includes('Rejected change to other.py using rewrite')))
  assert.deepEqual(r.checkpoints.map(f=>f['other.py']),['old','fixed'])
  // The malformed patch never reached a check. The replan gets one outcome
  // even though target selection and file replacement were separate calls.
  assert.deepEqual(r.evidence.repairs.map(e=>[e.tactic,e.status]),[['replan','stalled'],['edit','passed']])
})

test('replanning cannot repeat a failed patch on an incomplete excerpt, even with memory disabled',async t=>{
  const files={'main.py':large,'second.py':'input'}
  const r=await recover(t,{files,valid:f=>f['second.py']==='fixed',mode:'off',
    replies:[edit('missing','unused'),redirect('main.py'),edit('input','fixed')]})
  assert.deepEqual(r.calls,[['project_patch','main.py'],['project_replan',undefined],
    ['project_patch','second.py']])
  assert.match(r.prompts[1],/"main\.py" exhausted/)
  assert.match(r.prompts[1],/"second\.py" edit, rewrite/)
  assert.equal(r.result.stage,'verified')
  assert.equal(r.evidence.repairs,undefined)
  assert.equal(r.checks.length,2)
})

const failedRun={ok:false,exitCode:1,output:'NameError: binding is not defined'}

const access=(port,resource,status='200 OK')=>'INFO:     127.0.0.1:'+port+' - "GET /'+resource+' HTTP/1.1" '+status
const malformed=(port,fragment='"nimbus:blue…"')=>({
  ...failedRun,output:'SyntaxError: Unexpected token \'n\', '+fragment+' is not valid JSON\n'+
    'Server output\n'+access(port,'frame.html')+'\n'+access(port+1,'theme.css')+
    '\nVisible controls []\nSyntaxError: Unexpected token "distractor…"'
})
const widget={'main.py':'serve','frame.html':'distractor','theme.css':'body {}','lib/format.js':'nimbus:blue v2'}

test('distinctive quoted prefixes outrank successful HTTP requests and page text',()=>{
  for(const fragment of ['"nimbus:blue…"','"nimbus:blue..."','"nimbus:blue"...',"'nimbus:blue…'"]){
    const issue=malformed(158,fragment).output
    assert.deepEqual(repairTargets(widget,issue,{execution:plan}),['lib/format.js'])
    assert.equal(diagnosticSignature(issue),diagnosticSignature(malformed(32948,fragment).output))
    assert.equal(diagnosticSignature(issue),diagnosticSignature(issue.split('\nServer output')[0]))
  }
  const ambiguous={...widget,'theme.css':'/* nimbus:blue */'}
  assert.ok(repairTargets(ambiguous,malformed(441).output,{execution:plan}).includes('main.py'))
  const step='Step 3 failed: see SyntaxError "nimbus:blue…"\nVisible controls []'
  assert.notEqual(repairTargets(widget,step,{execution:plan})[0],'lib/format.js')
})

test('failed access records keep route and status across changing ports and cache busters',()=>{
  const key=(path,status,port)=>diagnosticSignature('Step 1 failed: click\nServer output\n'+
    access(port,path+'?v='+port,status))
  assert.equal(key('view.js','404 Not Found',906),key('view.js','404 Not Found',41030))
  assert.notEqual(key('other.js','404 Not Found',904),key('view.js','404 Not Found',904))
  assert.notEqual(key('view.js','500 Internal Server Error',904),key('view.js','404 Not Found',904))
  const failed=access(8210,'theme.css','404 Not Found')
  assert.equal(repairTargets(widget,failed,{execution:plan})[0],'theme.css')
})

test('successful requests remain in receipts but cannot buy a fresh attempt on a localized error',async t=>{
  const r=await recover(t,{files:widget,results:[malformed(981),malformed(2150),malformed(30921)],
    replies:[edit('nimbus:blue','try one'),'try two']})
  assert.deepEqual(r.calls,[['project_patch','lib/format.js'],['project_file','lib/format.js']])
  assert.ok(r.prompts.every(p=>!p.includes('HTTP/1.1')))
  assert.equal(r.result.report.workflow.receipts[0].output,malformed(981).output)
  assert.deepEqual(r.files,widget)
  assert.equal(r.checkpoints.length,1)
  assert.deepEqual(r.evidence.repairs.map(e=>e.status),['stalled','stalled'])
})

test('a unique clipped token late in one long line remains visible to the bounded patch',async t=>{
  const files={...widget,'lib/format.js':'blue '.repeat(3100)+widget['lib/format.js']}
  const r=await recover(t,{files,results:[malformed(50323)],replies:[edit('nimbus:blue','fixed')]})
  assert.deepEqual(r.calls,[['project_patch','lib/format.js']])
  assert.equal(r.result.stage,'verified')
  assert.match(r.prompts[0],/Excerpt starting at line 1\n.*nimbus:blue/)
  assert.ok(Buffer.byteLength(r.prompts[0].split('Excerpt starting at line 1\n')[1])<=9200)
})

test('an exhausted replan choice never spends another replan on unchanged evidence',async t=>{
  const files={'main.py':'old','second.py':'input','third.py':'third'}
  const r=await recover(t,{files,results:[failedRun,failedRun,failedRun],
    replies:[edit('old','bad'),'also bad',redirect('main.py'),edit('input','fixed')]})
  assert.deepEqual(r.calls,[['project_patch','main.py'],['project_file','main.py'],['project_replan',undefined],
    ['project_patch','second.py']])
  assert.equal(r.result.stage,'verified')
  assert.equal(r.files['main.py'],'old')
  assert.ok(!r.evidence.repairs.some(event=>event.tactic==='replan'))
})

test('an explicit missing module remains a valid replan after the existing source is exhausted',async t=>{
  const missing={...failedRun,output:"ModuleNotFoundError: No module named 'units'"}
  const r=await recover(t,{files:{'main.py':'import units'},results:[missing,missing,missing],
    replies:[edit('import units','import units as u'),'from units import x',redirect('units.py'),'x = 10']})
  assert.deepEqual(r.calls.at(-1),['project_file','units.py'])
  assert.equal(r.result.stage,'verified')
  assert.equal(r.files['main.py'],'import units')
  assert.equal(r.files['units.py'],'x = 10')
})

const manifest='requirements.txt'
const invalidVersion=line=>({ok:false,exitCode:126,
  output:'requirements.txt line '+line+' requires a supported public package and numeric versions'})
const requirements={files:{'main.py':'original',[manifest]:'Flask==latest\npython_dotenv>=1\n'},
  packages:['flask','python-dotenv','requests'],installResults:[invalidVersion(1)]}

test('an unresolved install gets at most one patch and one rewrite on the manifest, even as line numbers change',async t=>{
  const r=await recover(t,{...requirements,installResults:[invalidVersion(1),invalidVersion(2),invalidVersion(3)],
    replies:[edit('==latest','==3'),'flask>=3\npython-dotenv>=1\n']})
  assert.deepEqual(r.calls,[['project_patch',manifest],['project_file',manifest]])
  assert.equal(r.installs.length,3)
  assert.equal(r.actions.length,0)
  assert.equal(r.result.stage,'program')
  assert.deepEqual(r.files,requirements.files)
  assert.deepEqual(r.evidence.repairs,[])
  assert.ok(r.prompts.every(data=>!data.includes('Other interfaces')))
})

test('only the same approved dependencies can reach a retry and only confirmed execution earns credit',async t=>{
  const fixed='flask==3\npython-dotenv>=1\n'
  const r=await recover(t,{...requirements,replies:[edit('Flask==latest','requests'),fixed]})
  assert.deepEqual(r.installs.map(f=>f[manifest]),[requirements.files[manifest],fixed])
  assert.equal(r.result.stage,'verified')
  assert.deepEqual(r.actions,[{...requirements.files,[manifest]:fixed}])
  assert.deepEqual(r.evidence.repairs.map(e=>[e.kind,e.tactic,e.status]),[['manifest','rewrite','passed']])
})

test('erasing all declarations or changing them to comments cannot skip a required install',async t=>{
  const r=await recover(t,{...requirements,replies:[edit(requirements.files[manifest],'# removed'),'# empty']})
  assert.equal(r.installs.length,1)
  assert.equal(r.actions.length,0)
  assert.equal(r.calls.length,2)
  assert.deepEqual(r.files,requirements.files)
  assert.deepEqual(r.evidence.repairs,[])
})

test('unapproved names and sources, options and installer refusals cannot trigger edits',async t=>{
  for(const [text,receipt] of [
    ['flask\nunknown==1',invalidVersion(2)],['flask @ file:///tmp/x',invalidVersion(1)],
    ['-r more.txt\nflask',invalidVersion(1)],['flask',{...failedRun,output:'Connection timed out'}],
    ['flask',{...invalidVersion(1),output:'Operation not permitted'}]
  ]){
    const files={...requirements.files,[manifest]:text}
    const r=await recover(t,{...requirements,files,replies:[],installResults:[receipt]})
    assert.equal(r.calls.length,0)
    assert.equal(r.actions.length,0)
    assert.deepEqual(r.files,files)
    assert.deepEqual(r.evidence.repairs,[])
  }
})

test('an installer failure during a repair cannot open a different target or teach success',async t=>{
  for(const failed of [failedRun,{ok:true,exitCode:126},{ok:false,exitCode:0}]){
    const r=await recover(t,{...requirements,installResults:[invalidVersion(1),failed],
      replies:[edit('==latest','>=3')]})
    assert.equal(r.calls.length,1)
    assert.equal(r.actions.length,0)
    assert.notEqual(r.result.stage,'verified')
    assert.deepEqual(r.evidence.repairs,[])
    assert.deepEqual(r.files,requirements.files)
  }
})

test('a verified install unlocks program repair without crediting the intermediate failure',async t=>{
  const r=await recover(t,{...requirements,replies:[edit('==latest','>=3'),edit('original','fixed')],results:[failedRun]})
  assert.deepEqual(r.calls,[['project_patch',manifest],['project_patch','main.py']])
  assert.deepEqual(r.actions.map(f=>f['main.py']),['original','fixed'])
  assert.equal(r.result.stage,'verified')
  assert.deepEqual(r.evidence.repairs.map(e=>[e.kind,e.status]),[['binding','passed']])
})

test('repair prompts bound local interface advisories and prioritize the actual failing call',async t=>{
  const row={caller:'main.py',provider:'api.py',line:1,reason:'Wrong parameter name'}
  const contracts=[{...row,provider:'other.py',caller:'api.py',reason:'unrelated warning'},
    {...row,provider:'outside.py',reason:'untrusted path'}, {...row,line:0,reason:'invalid line'},
    ...[2,3,4,5].map(line=>({...row,line,reason:'different call '+line})),row,row]
  const results=[{...failedRun,output:'File "main.py", line 1, in start\nTypeError: unexpected keyword argument'}]
  const r=await recover(t,{files:{'main.py':'old','api.py':'source','other.py':'other'},contracts,results,replies:[edit('old','fixed')]})
  const prompt=r.prompts[0]
  const hints=prompt.split('Local interface checks (advisory)\n')[1].split('\nDetected locally')[0]
  assert.ok(Buffer.byteLength(hints)<=540)
  const parsed=hints.split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(parsed[0],row)
  assert.equal(parsed.length,3)
  assert.ok(parsed.every(h=>h.caller==='main.py'&&h.provider==='api.py'&&h.line>0))
  assert.equal(parsed.filter(h=>h.reason===row.reason).length,1)
  assert.equal(r.result.stage,'verified')
})

test('a syntax regression after a failed command retains the earlier source',async t=>{
  const r=await recover(t,{files:{'main.py':'old'},valid:f=>f['main.py']!=='broken',
    replies:[edit('old','broken'),'fixed'],results:[failedRun]})
  assert.deepEqual(r.actions.map(f=>f['main.py']),['old','fixed'])
  assert.deepEqual(r.evidence.repairs.map(e=>e.status),['regressed','passed'])
  assert.deepEqual(r.checkpoints.map(f=>f['main.py']),['old','fixed'])
})

test('page text alone cannot hide a change of failed step or turn a stall into progress',async t=>{
  const trace=(step,text)=>({...failedRun,output:step+'\nVisible controls []\n'+text.repeat(800)})
  const first='Step 1 failed: fill #field',second='Step 2 failed: click Save'
  const r=await recover(t,{files:{'main.py':'old'},
    results:[trace(first,'a'),trace(second,'a'),trace(second,'b')],
    replies:[edit('old','new'),edit('new','stuck'),redirect('main.py'),'fixed']})
  assert.deepEqual(r.calls.map(([purpose])=>purpose),['project_patch','project_patch','project_replan','project_file'])
  assert.deepEqual(r.checkpoints.map(f=>f['main.py']),['old','new','fixed'])
  assert.equal(r.result.stage,'verified')
})

test('changing a server access time cannot earn a new repair of the same failure',async t=>{
  const trace=(time)=>({...failedRun,output:'Step 3 failed: see Result\nServer output\n'+
    '127.0.0.1 - - [17/Dec/2026 '+time+'] "POST /items HTTP/1.1" 200 -\nVisible controls []'})
  const r=await recover(t,{files:{'main.py':'old'},results:[trace('09:30:02'),trace('09:31:27')],
    replies:[edit('old','new'),'fixed']})
  assert.deepEqual(r.calls.map(([purpose])=>purpose),['project_patch','project_file'])
  assert.deepEqual(r.checkpoints.map(f=>f['main.py']),['old','fixed'])
  assert.equal(r.result.stage,'verified')
})

for(const [name,second] of [
  ['refused execution',{ok:false,exitCode:126,output:'Operation not permitted'}],
  ['contradictory receipt',{ok:true,exitCode:1,output:''}]
])test(name+' cannot trigger a new repair or teach a successful transition',async t=>{
  const r=await recover(t,{files:{'main.py':'old'},replies:[edit('old','new')],results:[failedRun,second]})
  assert.equal(r.calls.length,1)
  assert.notEqual(r.result.stage,'verified')
  assert.equal(r.result.report.workflow.ok,false)
  assert.deepEqual(r.evidence.repairs,[])
})

const serviceError=(n,verb='GET',call='read',cause='TypeError: expected a sequence')=>({
  ok:false,exitCode:1,
  output:verb+' /items?nonce='+n+' returned 500\nServer output\n'+
    '  File "./.souldex-deps/parser/adapter.py", line '+n+', in '+call+'\n'+
    '    incoming_value = '+n+'\n'+cause+'\nVisible controls []\nitem '+n
})
test('service failures preserve endpoint, terminal cause and call site, dropping incidental values',()=>{
  const key=diagnosticSignature(serviceError(3).output)
  assert.equal(key,diagnosticSignature(serviceError(28).output))
  assert.notEqual(key,diagnosticSignature(serviceError(3,'POST').output))
  assert.notEqual(key,diagnosticSignature(serviceError(3,'GET','write').output))
  assert.notEqual(key,diagnosticSignature(serviceError(3,'GET','read','TypeError: expected a number').output))
  assert.notEqual(key,diagnosticSignature(serviceError(3).output.replace('/items','/totals')))
})

test('changing only intermediate server values does not reset attempted tactics or multiply lessons',async t=>{
  const files={'main.py':'old','other.py':'initial'}
  const r=await recover(t,{files,results:[1,2,3,4,5].map(n=>serviceError(n)),
    replies:[edit('old','changed'),'rewritten',redirect('other.py'),'different',edit('initial','attempt')]})
  assert.deepEqual(r.files,files)
  assert.deepEqual(r.calls.map(([type])=>type),['project_patch','project_file','project_replan','project_file','project_patch'])
  assert.deepEqual(r.evidence.repairs.map(e=>[e.tactic,e.status]),
    [['edit','stalled'],['rewrite','stalled'],['replan','stalled']])
  assert.equal(r.result.stage,'program')
  assert.equal(r.checkpoints.length,1)
})

const startup=(line,reason)=>({ok:false,exitCode:1,output:
  'Traceback (most recent call last):\n  File "./main.py", line '+line+', in <module>\n'+reason+
  '\nExited before opening the local port'})
const missing=name=>startup(1,"ImportError: cannot import name '"+name+"' from 'units' (./units.py)")
const attr=startup(4,"AttributeError: 'Unit' object has no attribute 'size'")
const denied={ok:false,exitCode:126,output:'Operation not permitted'}

test('only a provider change reaching a later statement in an unchanged caller earns partial launch credit',async t=>{
  const files={'main.py':'from units import Unit\n\n\nsize = Unit().size','units.py':'original'}
  const r=await recover(t,{files,launch:true,results:[missing('Unit'),missing('Alias'),missing('Other'),attr,missing('Unit'),denied],
    replies:[edit('Unit\n','Alias\n'),files['main.py'].replace('Unit','Other'),redirect('units.py'),'added',
      edit('size =','number ='),'replacement']})
  assert.equal(r.result.stage,'program')
  assert.equal(r.checkpoints[1]['units.py'],'added')
  assert.equal(r.checkpoints[1]['main.py'],files['main.py'])
  assert.ok(!r.checkpoints.some(f=>f['main.py'].includes('number =')))
  assert.equal(r.evidence.repairs.filter(e=>e.status==='progress').length,1)
  assert.ok(!r.evidence.repairs.some(e=>e.status==='stalled'))
  const progress=r.evidence.repairs.find(e=>e.status==='progress')
  assert.equal(progress.kind,'export')
  assert.equal(progress.tactic,'replan')
  assert.ok(r.evidence.repairs.some(e=>e.status==='regressed'))
  assert.ok(!r.evidence.repairs.some(e=>e.status==='passed'))
})

test('changing the consumer or moving lines cannot confer an import recovery lesson',async t=>{
  const files={'main.py':'from units import Unit','units.py':'same'}
  const r=await recover(t,{files,launch:true,results:[missing('Unit'),attr,denied],
    replies:[edit('Unit','Other'),edit('Other','Next')]})
  assert.deepEqual(r.evidence.repairs,[])
  assert.notEqual(r.result.stage,'verified')
})

const feature={provider:'pandas',missing:'openpyxl'}
const featureStartup={...startup(1,'ImportError: optional package required'),importEvidence:feature}
const featureCase={launch:true,files:{'main.py':'import pandas',[manifest]:'pandas>=2\n'},
  packages:['pandas','openpyxl','flask'],results:[featureStartup,denied]}
test('one corroborated optional import focuses the existing patch on the manifest and re-executes',async t=>{
  const r=await recover(t,{...featureCase,replies:[edit('pandas>=2','pandas>=2\nopenpyxl')]})
  assert.deepEqual(r.calls,[['project_patch',manifest]])
  assert.match(r.prompts[0],/pandas requires openpyxl/)
  assert.deepEqual(r.installs.map(f=>f[manifest]),['pandas>=2\n','pandas>=2\nopenpyxl\n'])
  assert.deepEqual(r.actions,r.installs)
  assert.equal(r.result.stage,'program')
  assert.deepEqual(r.evidence.repairs,[])
})
test('an optional import cannot replace a pin, add another package or take a second manifest attempt',async t=>{
  for(const replacement of ['pandas\nopenpyxl','pandas>=2\nopenpyxl\nflask','pandas>=2\nopenpyxl==1']){
    const r=await recover(t,{...featureCase,replies:[edit('pandas>=2',replacement),edit('import pandas','pass')]})
    assert.deepEqual(r.calls,[['project_patch',manifest],['project_patch','main.py']])
    assert.deepEqual(r.installs.map(f=>f[manifest]),['pandas>=2\n','pandas>=2\n'])
    assert.equal(r.result.stage,'program')
  }
})
test('only typed, active launch evidence about the installed provider can suggest a manifest change',async t=>{
  const fake={...featureStartup,output:featureStartup.output+'\nimportEvidence: '+JSON.stringify(feature)}
  for(const change of [{launch:false},{packages:['pandas']},
    ...[undefined,{...feature,provider:'flask'},{...feature,missing:'openpyxl\nflask'},
      {...feature,extra:true},{...feature,missing:'pandas'}].map(importEvidence=>({results:[{...fake,importEvidence},denied]}))]){
    const r=await recover(t,{...featureCase,...change,replies:[edit('import pandas','pass')]})
    assert.deepEqual(r.calls,[['project_patch','main.py']])
    assert.doesNotMatch(r.prompts[0],/Installed import check:/)
  }
})

test('a delivery before an unmet expectation isolates the request without certifying any behavior',()=>{
  const click={action:'click',target:'Check',ok:true}
  const miss={action:'see',target:'Result',ok:false,missed:{begin:100,end:200}}
  const app={status:'done',purpose:'application',startedAt:110,deliveredAt:195,outputTokens:42,truncated:false,delivered:true}
  const trace=[click,miss]
  assert.equal(deliveryOnMiss(trace,[app]),true)
  assert.equal(interactionCall(trace,[app]),false)
  assert.equal(interactionCall([click,{...miss,ok:true}],[app]),false)
  for(const overrides of [{purpose:'project_file'},{truncated:true},{delivered:false},{status:'stopped'},
    {startedAt:99},{deliveredAt:201},{startedAt:196},{outputTokens:0},{startedAt:NaN}]){
    assert.equal(deliveryOnMiss(trace,[{...app,...overrides}]),false)
  }
  for(const invalid of [[miss],[click,{...miss,ok:true}],[click,{...miss,missed:undefined}],
    [click,{...miss,action:'gone'}],[{...click,action:'reload'},miss],[{...click,ok:false},miss]]){
    assert.equal(deliveryOnMiss(invalid,[app]),false)
  }
})

test('only a bounded single response shape can enter repair advice',()=>{
  const row={purpose:'application',status:'done',truncated:false,delivered:true,outputTokens:20,
    formatRequested:false,responseShape:'non_json',prompt:'private input',text:'private result'}
  assert.match(missedResponseHint([row]),/not a strict JSON value without JSON mode/)
  assert.doesNotMatch(missedResponseHint([row]),/private/)
  assert.match(missedResponseHint([{...row,formatRequested:true,responseShape:'object'}]),/a JSON object with JSON mode/)
  for(const extra of [{responseShape:'__proto__'},{responseShape:'untrusted'},{truncated:true},{delivered:false}]){
    assert.equal(missedResponseHint([{...row,...extra}]),'')
  }
  assert.equal(missedResponseHint([row,row]),'')
  assert.equal(missedResponseHint([]),'')
})

test('a matching terminal Python frame exposes the full fault line inside the same byte allowance',()=>{
  const view={path:'part.py',complete:false,start:1,text:'head\n'.repeat(36)}
  const line='    item = missing("אבג 🌳")'
  const source=view.text+'尾\n'.repeat(60)+line+'\r\n'+'next\n'.repeat(77)
  const issue='Traceback (most recent call last):\r\n  File "./part.py", line 97, in render\r\n'+
    line+'\r\n           ^^^^^^^\r\nNameError: missing\r\nExited before opening the local port'
  const actual=statementExcerpt(view,source,issue)
  assert.equal(actual.text.split('\n')[97-actual.start],line+'\r')
  assert.equal(actual.complete,false)
  assert.ok(source.includes(actual.text))
  assert.ok(Buffer.byteLength(actual.text)<=Buffer.byteLength(view.text))
  for(const invalid of [issue.replace('line 97','line 98'),issue.replace('part.py','else.py'),
    issue.replace('item =','answer ='),issue.replace('NameError','Success'),
    'Step 2 failed: see X\nVisible controls []\n'+issue,issue+'\n'+issue]){
    assert.equal(statementExcerpt(view,source,invalid),view)
  }
  const small={...view,text:'x'}
  assert.equal(statementExcerpt(small,source,issue),small)
})

test('a large-file repair can replace a unique corroborated line outside the keyword window',async t=>{
  const headline='# NameError call last exited python main module Traceback unknown_item is not defined in render\n'
  const find='    return unknown_item(value)'
  const source=headline.repeat(165)+'def render(value):\n'+find+'\n'
  const trace='Traceback (most recent call last):\n  File "./main.py", line 167, in render\n'+find+
    "\n           ^^^^^^^^^^^^\nNameError: name 'unknown_item' is not defined"
  const r=await recover(t,{files:{'main.py':source},results:[{...failedRun,output:trace}],
    replies:[edit(find,'    return value')]})
  assert.equal(r.result.stage,'verified')
  assert.equal(r.actions.length,2)
  assert.deepEqual(r.calls,[['project_patch','main.py']])
  assert.ok(r.prompts[0].split('Excerpt starting at line ').at(-1).includes(find))
  assert.equal(r.files['main.py'],source.replace(find,'    return value'))
})

function longFrame(prefix='x\n'.repeat(4600),eol='\n'){
  const line='    result = unknown_item(value)'
  const normalize=text=>text.replaceAll('\n',eol)
  const view={path:'part.py',text:normalize(prefix),complete:false,start:1}
  const before=prefix+'x\n'.repeat(10000)+'def render(value):\n'
  const number=before.split('\n').length
  const source=normalize(before+line+'\n'+'x\n'.repeat(10600))
  const problem=['Traceback (most recent call last):','  File "./part.py", line '+number+', in render',
    line,'             ^^^^^^^^^^^^',"NameError: name 'unknown_item' is not defined"].join(eol)
  return {view,source,number,line,problem}
}

test('the complete rendered excerpt including its new line number stays inside the prior allowance',()=>{
  const cost=v=>Buffer.byteLength('Excerpt starting at line '+v.start+'\n'+v.text)
  for(const eol of ['\n','\r\n']){
    const {view,source,number,line,problem}=longFrame('x\n'.repeat(eol==='\n'?4600:3066),eol)
    const moved=statementExcerpt(view,source,problem)
    assert.equal(moved.text.split('\n')[number-moved.start]?.trim(),line.trim())
    assert.ok(cost(moved)<=cost(view))
    assert.ok(source.includes(moved.text))
    assert.equal(moved.complete,false)
  }
})

test('a comment or string containing the quote is not the visible fault row',()=>{
  for(const quote of ['# result = unknown_item(value)','label = "result = unknown_item(value)"']){
    const {view,source,number,line,problem}=longFrame(quote+'\n'+'x\n'.repeat(100))
    const moved=statementExcerpt(view,source,problem)
    assert.equal(moved.text.split('\n')[number-moved.start],line)
  }
})

test('the terminal frame cannot be separated from its one traceback by another error or log truncation',()=>{
  const {view,source,problem}=longFrame()
  for(const other of ['Example '+problem,problem.replace('  File ','KeyError: earlier\n  File '),
    problem+'\n'+'x'.repeat(4200)+'\n'+problem])
    assert.equal(statementExcerpt(view,source,other),view)
})

test('a server 404 for directly linked existing assets points first to the unique Python serving module',()=>{
  const files={'main.py':'def do_GET(self):\n    return read("index.html")',
    'index.html':'<link rel="stylesheet" href="./theme.css?v=7"><script type="module" src="/ui/app.js"></script>',
    'theme.css':'body {}','ui/app.js':'start()'}
  const info='Failed to load resource: the server responded with a status of 404 (Not Found)'
  const issue='GET /theme.css returned 404\nGET /ui/app.js returned 404\n'+info+'\nVisible controls []\nExample'
  for(const raw of [issue,'GET /ui/app.js returned 404\n'+info+'\nVisible controls []',
      issue.replace('\nVisible controls','\nServer output\n'+access(8070,'theme.css','404 Not Found')+'\nVisible controls')]){
    const targets=repairTargets(files,raw,{execution:plan})
    assert.equal(targets[0],'main.py')
    assert.deepEqual(targets.slice().sort(),Object.keys(files).sort())
    assert.equal(repairTargets({...files,'main.py':'@app.get("/")\ndef start():\n    return read("index.html")'},raw,{execution:plan})[0],'main.py')
  }
})

test('an asset name alone never changes ownership on an unrelated or ambiguous failure',()=>{
  const entry='def do_GET(self):\n    return read("index.html")'
  const files={'main.py':entry,'index.html':'<script src="ui/app.js"></script>','ui/app.js':'start()'}
  const issue='GET /ui/app.js returned 404\nVisible controls []'
  const first=(f=files,raw=issue,execution=plan)=>repairTargets(f,raw,{execution})[0]
  for(const other of [
    {'main.py':entry+'\nserve("/public/app.js")'},
    {'main.py':entry+'\napp.mount("/public", assets)'},
    {'other.py':entry},
    {'other/app.js':'alternate()'},
    {'index.html':'<base href="/other/">'+files['index.html']},
    {'index.html':'<!-- '+files['index.html']+' -->'},
    {'index.html':'<script src="/wrong.js"></script>'},
    {'index.html':'<script type="application/json" src="ui/app.js"></script>'},
    {'index.html':'<script src="{{ name }}"></script>'},
  ])assert.equal(first({...files,...other}),'ui/app.js')
  for(const raw of ['GET /ui/app.js returned 500\nVisible controls []',access(8856,'ui/app.js','404 Not Found'),
    issue.replace('GET','POST'),issue.replace('Visible controls','Server output\nPermission denied\nVisible controls')])
    assert.equal(first(files,raw),'ui/app.js')
  assert.equal(first(files,issue,{...plan,kind:'static'}),'ui/app.js')
  assert.equal(first(files,issue,{...plan,command:['node','main.py']}),'ui/app.js')
  assert.equal(first(files,'File "index.html", line 1\n'+issue),'index.html')
  assert.equal(first(files,'Step 1 failed: see Result\nVisible controls []\n'+issue),'index.html')
})

test('relative web paths resolve through an explicit server mount, including a direct import',()=>{
  const server='from starlette.staticfiles import StaticFiles\n'+
    'web.mount("/theme", StaticFiles(directory="public/icons"), name="icons")\n'+
    '@web.get("/")\ndef page(): return FileResponse("templates/tool.html")'
  const files={'main.py':'from reports import web\nimport uvicorn\nuvicorn.run(web)',
    'reports.py':server,'templates/tool.html':'<link rel="stylesheet" href="./tables/day.css?v=4"><script src="/public/icons/calc.js"></script>',
    'public/icons/tables/day.css':'body {}','public/icons/calc.js':'draw()'}
  const issue='GET /tables/day.css returned 404\nGET /public/icons/calc.js returned 404\nServer output\n[redacted]\nVisible controls ["Open"]'
  assert.equal(repairTargets(files,issue,{execution:plan})[0],'templates/tool.html')
  const result=assetDiagnosis(files,issue,plan)
  assert.match(result.note,/\/theme\/tables\/day\.css/)
  assert.match(result.note,/\/theme\/calc\.js/)
  const root={...files,'reports.py':server.replace('"/theme"','"/"').replace('"), name','", html=True), name')}
  assert.equal(assetDiagnosis(root,issue,plan),undefined,'a correctly addressed asset also failed')
  const bare={'main.py':'from starlette.staticfiles import StaticFiles\nsite.mount("/", StaticFiles(directory="views", html=True))',
    'views/index.html':'<script src="/views/charts.js"></script>','views/charts.js':'plot()'}
  assert.equal(assetDiagnosis(bare,'GET /views/charts.js returned 404\nVisible controls []',plan).path,'views/index.html')
  for(const other of [
    {'main.py':'print("Other project")'},
    {'reports.py':server.replace('"/theme"','url')},
    {'reports.py':'"""'+server+'"""'},
    {'reports.py':server+'\nweb.mount("/additional", other)'},
    {'reports.py':server+'\n@web.get("/theme/calc.js")\ndef serve(): pass'},
    {'public/icons/extra/calc.js':'draw()'},
    {'templates/tool.html':files['templates/tool.html'].replace('tables/day','night')},
  ])assert.equal(assetDiagnosis({...files,...other},issue,plan),undefined)
  for(const raw of [issue.replace('404','403'),issue.replace('[redacted]','ValueError: unknown service'),
    issue.replace('GET','PUT'),issue.replace('Visible controls','other')])assert.equal(assetDiagnosis(files,raw,plan),undefined)
})
