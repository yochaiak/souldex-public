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

test('existing-file target purpose remains verbatim once in the plan on both attempts',async()=>{
  const {pending,calls}=exercise([new Error('context_limit'),correction])
  await pending
  assert.deepEqual(calls.map(c=>c.purpose),['project_blueprint','project_extend','project_extend'])
  for(const call of calls.slice(1)){
    assert.equal(call.prompt.split('Enable details').length,2)
    assert.ok(call.prompt.includes('Extend panel.js as planned.'))
  }
  assert.ok(calls[2].prompt.startsWith(calls[1].prompt))
})
