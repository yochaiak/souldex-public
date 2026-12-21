import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {test} from 'node:test'
import {build} from 'vite'

const input=resolve('src/chat/projectAssembly.ts')
const {output}=await build({configFile:false,ssr:{noExternal:['parse5','entities']},logLevel:'error',build:{write:false,ssr:true,minify:false,
  rollupOptions:{input,output:{format:'es'}}}})
const {assembleProject}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const checked={kind:'static',command:[],usesModel:false,steps:[
  {action:'click',target:'Open',value:''},{action:'see',target:'Ready',value:''}]}
const next={...checked,steps:[{action:'click',target:'Expand'},{action:'see',expectedText:'Details shown'}]}
const baseline={'index.html':'<button>Open</button>','panel.js':'start()\nrender()\nrender()\n','tests/panel.js':'keep()'}
const edit=(find,content)=>({edits:[{find,content}]})
const correction=edit('start()','start()\nexpand()')
function exercise(replies,{base=baseline,paths=['panel.js'],packages=[],resume,completedPaths=[]}={}){
  const checkpoints=[],calls=[],issues=[]
  const plan={summary:'Extend',execution:next,
    connections:paths.filter(path=>path.endsWith('.js')).map(provider=>({caller:'index.html',provider,contract:'Load script'})),
    files:paths.map(path=>({path,purpose:'Enable details'}))}
  const stage={base:Object.freeze({...base}),completedPaths,previous:checked,passed:[checked],direction:'Expand the details'}
  const pending=assembleProject({
    request:[{role:'user',content:'Expand the details'}],environment:'Local',packages,stage,
    resume:resume?{files:resume,plan}:undefined,signal:new AbortController().signal,progress(){},
    checkpoint:async(files,_,finished)=>checkpoints.push({files,finished}),issue:reason=>issues.push(reason),
    call:async(purpose,prompt)=>{
      calls.push({purpose,prompt:prompt.at(-1).content})
      if(purpose==='project_blueprint')return JSON.stringify(plan)
      const reply=replies.shift()
      if(reply instanceof Error)throw reply
      assert.notEqual(reply,undefined,'unexpected generation')
      return typeof reply==='string'?reply:JSON.stringify(reply)
    }
  })
  return {pending,checkpoints,calls,issues}
}

for(const [reason,invalid,hint] of [
  ['missing',edit('injected-anchor','discard'),/anchor absent/],
  ['ambiguous',edit('render()','discard'),/anchor repeats/],
  ['unchanged',edit('start()','start()'),/No change/],
  ['malformed','{',/Incomplete JSON/],
  ['empty',{edits:[]},/Missing valid edits/]
])test(reason+' amendment gets one concise diagnostic and cannot checkpoint its failed attempt',async()=>{
  const {pending,calls,checkpoints}=exercise([invalid,correction])
  await pending
  assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_extend','project_extend'])
  const feedback=calls[2].prompt.slice(calls[1].prompt.length)
  assert.match(feedback,hint)
  assert.ok(feedback.length<130)
  assert.doesNotMatch(feedback,/injected-anchor|discard/)
  assert.deepEqual(checkpoints,[{finished:'panel.js',files:{...baseline,'panel.js':'start()\nexpand()\nrender()\nrender()\n'}}])
})

test('a partial patch and an ineffective retry cannot claim an existing file',async()=>{
  const partial={edits:[...correction.edits,{find:'absent',content:'invalid'}]}
  const {pending,calls,checkpoints}=exercise([partial,edit('start()','start()')])
  await assert.rejects(pending,/project_extension_incomplete/)
  assert.equal(calls.length,3)
  assert.match(calls[2].prompt,/Edit 2 anchor absent/)
  assert.deepEqual(checkpoints,[])
})

test('the two shared retries are not replenished for each planned edit',async()=>{
  const bad={edits:[]}
  const paths=['one.js','two.js','three.js']
  const base={...baseline,...Object.fromEntries(paths.map(p=>[p,'start()']))}
  const {pending,calls,checkpoints}=exercise([bad,correction,bad,correction,bad],{paths,base})
  await assert.rejects(pending,/project_extension_incomplete/)
  assert.equal(calls.filter(c=>c.purpose==='project_extend').length,5)
  assert.deepEqual(checkpoints.map(c=>c.finished),paths.slice(0,2))
  assert.equal(checkpoints[1].files['three.js'],'start()')
})

test('resume only skips real changes, preserving completed work and the previous tree',async()=>{
  const paths=['index.html','panel.js']
  const resume={...baseline,'index.html':'<button>Expand</button>'}
  const {pending,calls,checkpoints}=exercise([correction],{resume,paths,completedPaths:paths})
  await pending
  assert.deepEqual(calls.map(c=>c.purpose),['project_extend'])
  assert.deepEqual(checkpoints.map(c=>c.finished),['panel.js'])
  assert.equal(checkpoints[0].files['index.html'],resume['index.html'])
  assert.equal(resume['panel.js'],baseline['panel.js'])
})

test('a previously empty module can receive an implementation, existing tests stay protected',async()=>{
  const base={...baseline,'panel.js':''}
  const {pending,calls,checkpoints}=exercise(['start()'],{base})
  await pending
  assert.equal(calls.at(-1).purpose,'project_file')
  assert.equal(checkpoints[0].files['panel.js'],'start()')
  const rejected=exercise([],{paths:['tests/panel.js']})
  await assert.rejects(rejected.pending,/project_plan_invalid/)
  assert.deepEqual(rejected.checkpoints,[])
})

test('existing declarations and constraints survive an addition even without a matching active import',async()=>{
  const old='# keep\nFlask>=2,<=3\npython_dotenv==1'
  const base={...baseline,'server.py':'import requests','requirements.txt':old}
  const {pending,checkpoints}=exercise([{packages:[{name:'requests',specifier:''}]}],
    {base,paths:['requirements.txt'],packages:['flask','python-dotenv','requests']})
  await pending
  assert.equal(checkpoints[0].files['requirements.txt'],old+'\nrequests\n')
})

test('no dependency additions do not mask valid changes or claim a completed amendment',async()=>{
  const base={...baseline,'server.py':'import flask','requirements.txt':'flask>=2\n'}
  const {pending,calls,checkpoints}=exercise([correction],{base,paths:['requirements.txt','panel.js'],packages:['flask']})
  await pending
  assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_extend'])
  assert.deepEqual(checkpoints.map(c=>c.finished),['panel.js'])
  const empty=exercise([],{base,paths:['requirements.txt'],packages:['flask']})
  await assert.rejects(empty.pending,/project_extension_incomplete/)
  assert.deepEqual(empty.checkpoints,[])
})

test('permissions and unavailable workers propagate immediately',async()=>{
  for(const code of ['permission_denied','worker_unavailable']){
    const {pending,calls,checkpoints}=exercise([Error(code)])
    await assert.rejects(pending,{message:code})
    assert.equal(calls.length,2)
    assert.deepEqual(checkpoints,[])
  }
})

test('new behavior uses only an added block when a single source line is known',async()=>{
  const insertion={edits:[{op:'insert_after',find:'start()',content:'initializeFilters()'}]}
  const {pending,checkpoints}=exercise([insertion])
  await pending
  assert.equal(checkpoints[0].files['panel.js'],'start()\ninitializeFilters()\nrender()\nrender()\n')
})
test('only a complete visible file allows an append, and unrelated files are preserved',async()=>{
  const add={edits:[{op:'append',find:'',content:'wireFilters()'}]}
  const {pending,checkpoints}=exercise([add])
  await pending
  assert.deepEqual(checkpoints[0].files,{...baseline,'panel.js':baseline['panel.js']+'wireFilters()\n'})
  const hidden=exercise([add,add],{base:{...baseline,'panel.js':'start()\n'.repeat(1600)}})
  await assert.rejects(hidden.pending,/project_extension_incomplete/)
  assert.deepEqual(hidden.checkpoints,[])
})
test('an amendment cannot introduce a move, a deletion or a write to another file',async()=>{
  for(const op of ['delete','move','write']){
    const invalid={edits:[{op,find:'start()',content:'other.js'}]}
    const {pending,checkpoints}=exercise([invalid,invalid])
    await assert.rejects(pending,/project_extension_incomplete/)
    assert.deepEqual(checkpoints,[])
  }
})
