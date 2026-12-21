import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

const {output}=await build({configFile:false,logLevel:'error',build:{write:false,ssr:true,minify:false,
  rollupOptions:{input:'src/chat/projectLinks.ts',output:{format:'es'}}}})
const {readConnections,assemblyOrder,connectionsFor}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const paths=['server.py','view.js','orders.py','storage.py','requirements.txt']
const api={caller:'view.js',provider:'server.py',contract:'POST /orders with {item, count} returns {receiptId}'}
const logic={caller:'server.py',provider:'orders.py',contract:'submit(item, count) -> int'}
const store={caller:'orders.py',provider:'storage.py',contract:'save(order) -> id'}
const plan={files:paths.map(path=>({path,purpose:'Module'})),connections:[api,logic,store]}
test('both ends see the same API and only relevant neighbors before writing',()=>{
  assert.deepEqual(assemblyOrder(plan).map(x=>x.path),['storage.py','orders.py','server.py','view.js','requirements.txt'])
  for(const path of paths){
    const view=connectionsFor(plan,path)
    for(const edge of plan.connections)
      assert.equal(view.includes(edge.contract),[edge.caller,edge.provider].includes(path))
  }
})
test('unknown sources, unsafe paths and self-calls cannot be invented by a file plan',()=>{
  for(const provider of ['fake.js','../store','view.js','/etc','']){
    assert.throws(()=>readConnections([{...api,provider}],paths))
  }
  assert.throws(()=>readConnections([api],['new.py'],{'view.js':'','server.py':''}))
  assert.deepEqual(readConnections([api],['view.js'],{'server.py':''}),[api])
  assert.throws(()=>readConnections([],paths))
  assert.deepEqual(readConnections([],['index.html']),[])
})
test('cycles terminate, each source appears once, dependencies are resolved last',()=>{
  const cycle={...logic,caller:'storage.py',provider:'server.py'}
  const sorted=assemblyOrder({...plan,connections:[...plan.connections,cycle]})
  assert.deepEqual(new Set(sorted.map(f=>f.path)),new Set(paths))
  assert.equal(sorted.length,paths.length)
  assert.equal(sorted.at(-1).path,'requirements.txt')
})


test('the local model supplies one plan and both real writer requests get the same contract',async()=>{
  const buildResult=await build({configFile:false,logLevel:'error',ssr:{noExternal:['parse5','entities']},build:{
    write:false,ssr:true,minify:false,rollupOptions:{input:'src/chat/projectAssembly.ts',output:{format:'es'}}
  }})
  const {assembleProject}=await import('data:text/javascript;base64,'+Buffer.from(buildResult.output[0].code).toString('base64'))
  const calls=[],checkpoints=[]
  const plan={summary:'Connect providers',files:['orders.py','storage.py'].map(path=>({path,purpose:'Implement the shared contract'})),
    execution:{kind:'command',usesModel:false,command:['python','orders.py'],steps:[]},connections:[store]}
  const out=await assembleProject({request:[{role:'user',content:'Add an order'}],
    stage:{completedPaths:[],passed:[],direction:'Add an order and store it'},environment:'Local',
    signal:new AbortController().signal,
    call:async(purpose,messages)=>{
      calls.push({purpose,prompt:messages.at(-1).content})
      if(purpose==='project_blueprint')return JSON.stringify(plan)
      return calls.length===2?'def save(order):\n    return order["id"]\n':'from storage import save\nprint(save({"id":1}))\n'
    },
    checkpoint:async(_files,_plan,name)=>checkpoints.push(name),issue:s=>assert.fail(s),progress(){}
  })
  assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_file','project_file'])
  assert.deepEqual(checkpoints,['storage.py','orders.py'])
  for(const c of calls.slice(1))assert.ok(c.prompt.includes(store.contract))
  assert.ok(calls[2].prompt.includes('def save(order)'))
  assert.deepEqual(out.plan.connections,[store])
})

test('the markup precedes assets that depend on its controls',()=>{
  const files=['ui.css','tools.js','index.html'].map(path=>({path,purpose:'Web controls'}))
  const connections=files.slice(0,2).map(({path})=>({caller:'index.html',provider:path,contract:'Activates the toolbar'}))
  assert.deepEqual(assemblyOrder({files,connections}).map(f=>f.path),['index.html','ui.css','tools.js'])
})


test('the stylesheet writer can see real structural selectors without copying page text',async()=>{
  const result=await build({configFile:false,logLevel:'error',ssr:{noExternal:['parse5','entities']},build:{
    write:false,ssr:true,minify:false,rollupOptions:{input:'src/chat/projectLayout.ts',output:{format:'es'}}
  }})
  const {layoutOutline}=await import('data:text/javascript;base64,'+Buffer.from(result.output[0].code).toString('base64'))
  const files={'index.html':'<main class="shell"><section id="results" class="narrow panel"><input value="secret"><button id="go">Private</button></section></main><script>hidden()</script>'}
  const outline=layoutOutline(files,'styles.css')
  assert.match(outline,/main\.shell\n  section#results\.narrow\.panel\n   input\n   button#go/)
  assert.doesNotMatch(outline,/secret|Private|hidden/)
  assert.equal(layoutOutline(files,'app.js'),'')
  assert.ok(Buffer.byteLength(layoutOutline(files,'app.css',24))<=24)
})

test('a disconnected Python model provider is advisory, dynamic imports and real call chains abstain',async()=>{
  const {disconnectedInference}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
  const files={'server.py':'def caption(request):\n    return "ok"','images.py':'from local_model import query','local_model.py':'import os\nhost=os.getenv("OLLAMA_HOST")'}
  const plan={execution:{kind:'server',command:['python','server.py'],usesModel:true,steps:[]}}
  const issue=disconnectedInference(files,plan)
  assert.equal(issue.path,'server.py')
  assert.equal(issue.related,'local_model.py')
  for(const source of ['from images import caption','import local_model','import importlib','from . import images'])
    assert.equal(disconnectedInference({...files,'server.py':source},plan),undefined)
  assert.equal(disconnectedInference(files,{execution:{...plan.execution,usesModel:false}}),undefined)
})
