import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {build} from 'vite'
import {previewTree} from '../src/chat/projectFiles.ts'

const {output}=await build({configFile:false,ssr:{noExternal:['parse5','entities']},logLevel:'error',build:{write:false,ssr:true,minify:false,
  rollupOptions:{input:'src/chat/projectAssembly.ts',output:{format:'es'}}}})
const {assembleProject,fileBody,parseFilePlan,priorInterfaces}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const plan=paths=>JSON.stringify({summary:'Local files',files:paths.map(path=>({path,purpose:'data'}))})

test('validate all proposed paths before producing any file',()=>{
  for(const paths of [[],['../out.txt'],['a','a'],['README.md','readme.md'],['a/b','a'],['.env'],['src/private/key']]){
    assert.throws(()=>parseFilePlan(plan(paths)))
  }
  assert.equal(parseFilePlan(plan(['text/first.md','second.txt'])).files.length,2)
})

const control={action:'click',target:'#submit'}
const scenario=steps=>JSON.stringify({...JSON.parse(plan(['main.py'])),
  execution:{kind:'server',command:['python','main.py'],usesModel:true,steps}})

test('the constrained manifest and step decoder share the browser key contract',()=>{
  // Read the adapter schema without constructing its runtime or calling a model.
  const code='import json,runpy;print(json.dumps(runpy.run_path("../../adapters/assistant.py")["STEP"]))'
  const {anyOf}=JSON.parse(execFileSync('python3',['-I','-B','-c',code],{encoding:'utf8'}))
  const fields=Object.fromEntries(anyOf.flatMap(({properties,required,additionalProperties})=>{
    assert.equal(additionalProperties,false)
    assert.deepEqual(required,Object.keys(properties))
    return properties.action.enum.map(action=>[action,properties])
  }))
  assert.deepEqual(Object.keys(fields.click),['action','target'])
  for(const action of ['fill','select','press'])assert.deepEqual(Object.keys(fields[action]),['action','target','value'])
  for(const action of ['see','gone'])assert.deepEqual(Object.keys(fields[action]),['action','expectedText'])
  for(const action of ['reload','restart'])assert.deepEqual(Object.keys(fields[action]),['action'])
  assert.equal(fields.fill.value.minLength,1)
  assert.equal(fields.select.target.minLength,1)
  assert.equal(fields.see.expectedText.minLength,2)
  const worker=readFileSync(new URL('../scripts/preview.cjs',import.meta.url),'utf8')
  const keys=JSON.parse(worker.match(/const keys\s*=\s*new Set\((\[[^\]]+\])\)/)[1].replaceAll("'",'"'))
  assert.deepEqual(fields.press.value.enum,keys)
  for(const value of keys){
    const press={action:'press',target:'Message',value}
    const {execution}=parseFilePlan(scenario([press,{action:'see',expectedText:'Done'}]),'new')
    assert.deepEqual(execution.steps[0],press)
  }
})

test('typed expectations are literal output, a persisted plan remains stable',()=>{
  const input={action:'fill',target:'#item',value:'Pine'}
  const see={action:'see',expectedText:'Pine'}
  const p=parseFilePlan(scenario([input,control,see,{action:'restart'},see,control,{action:'gone',expectedText:'Pine'}]))
  assert.deepEqual(p.execution.steps[1],{...control,value:''})
  assert.deepEqual(p.execution.steps[2],{action:'see',target:'Pine',value:'slow'})
  assert.deepEqual(p.execution.steps[3],{action:'restart',target:'',value:''})
  assert.deepEqual(p.execution.steps.at(-1),{action:'gone',target:'Pine',value:''})
  assert.deepEqual(parseFilePlan(JSON.stringify(p)),p)
  for(const invalid of [{...see,target:'other'},{...see,value:'wrong'},{...control,expectedText:'Pine'},
    {action:'see',expectedText:123}]){
    assert.throws(()=>parseFilePlan(scenario([control,invalid])))
  }
})

test('a saved result selector or old click is replayed exactly and cannot bypass new decoding',()=>{
  const stored=scenario([{...control,value:'legacy'},{action:'see',target:'#status',value:'Ready'}])
  assert.deepEqual(parseFilePlan(stored),JSON.parse(stored))
  assert.throws(()=>parseFilePlan(stored,'new'))
  const select={action:'select',target:'שפה',value:'he'}
  const steps=[select,control,{action:'see',expectedText:'דוח מלא'},{action:'reload'},{action:'see',expectedText:'דוח מלא'}]
  const run=parseFilePlan(scenario(steps),'new').execution
  assert.deepEqual(run.steps[0],select)
  assert.deepEqual(run.steps[3],{action:'reload',target:'',value:''})
})

test('new plans fail closed on malformed actions and unsupported keys',()=>{
  const see={action:'see',expectedText:'Result 12'}
  for(const step of [
    {...control,value:'Enter'},{...control,value:''},{...control,target:' '},{...control,extra:true},
    {action:'press',target:'#topic',value:''},{action:'press',target:'#topic',value:'enter'},
    {action:'press',target:'#topic',value:'Ctrl+Enter'},{action:'press',target:'#topic',value:'Enter',extra:true},
    {action:'select',target:'#mode',value:''},{action:'fill',target:'',value:'text'},
    {action:'fill',target:'#text',value:' '.repeat(5)},{action:'fill',target:'#text',value:'x'.repeat(601)},
    {action:'reload',target:''},{action:'restart',value:''},{action:'hover',target:'#item'},
    {action:'see',target:'Legacy',value:''},{action:'gone',expectedText:'Result 12',value:''}
  ])assert.throws(()=>parseFilePlan(scenario([step,control,see]),'new'),/project_plan_invalid/)
})

test('check for a completed visible outcome in the same interaction before any model reload',()=>{
  const see=expectedText=>({action:'see',expectedText})
  const result=see('Report generated')
  for(const expectedText of ['Loading…','Generating a response...','Please wait','טוען...','Run report']){
    const steps=[{...control,target:'Run report'},see(expectedText),result]
    assert.throws(()=>parseFilePlan(scenario(steps),'new'))
  }
  assert.throws(()=>parseFilePlan(scenario([control,{action:'reload'},result]),'new'))
  assert.throws(()=>parseFilePlan(scenario([control,result,{action:'gone',expectedText:result.expectedText}]),'new'))
  assert.throws(()=>parseFilePlan(scenario([control,result,{action:'restart'},result]),'new'),
    error=>/restart.*previously filled value/.test(error.feedback))
  assert.doesNotThrow(()=>parseFilePlan(scenario([control,see('Loading complete')]),'new'))
})

test('one focused retry precedes source generation, two invalid plans produce no files',async()=>{
  const bad=scenario([{action:'press',target:'Item',value:'unsupplied-key'},{action:'see',expectedText:'Ready'}])
  const good=scenario([control,{action:'see',expectedText:'Ready'}])
  for(const [second,valid] of [[bad,false],[good,true]]){
    const calls=[],issues=[],replies=[bad,second,'source']
    const build=assembleProject({
      request:[{role:'user',content:'Build an app.'}],environment:'Local tools',
      signal:new AbortController().signal,progress(){},checkpoint:async()=>{},
      issue:s=>issues.push(s),call:async(purpose,prompt)=>{calls.push({purpose,prompt});return replies.shift()}
    })
    if(valid)await build
    else await assert.rejects(build,/project_plan_invalid/)
    assert.deepEqual(calls.map(c=>c.purpose),['project_manifest','project_manifest',...(valid?['project_file']:[])])
    assert.equal(issues.length,1)
    assert.match(calls[1].prompt.at(-1).content,/Step 1.*press.*Enter/)
    assert.doesNotMatch(calls[1].prompt.at(-1).content,/unsupplied-key/)
  }
})

test('the planner corrects a selector used as a result before writing any source',async()=>{
  const calls=[],issues=[]
  const replies=[scenario([control,{action:'see',expectedText:'#output'}]),
    scenario([control,{action:'see',expectedText:'42'}]),'source']
  const result=await assembleProject({
    request:[{role:'user',content:'Build a small app using a local model.'}],
    environment:'Local tools',signal:new AbortController().signal,progress(){},checkpoint:async()=>{},
    issue:s=>issues.push(s),call:async(purpose,prompt)=>{calls.push({purpose,prompt});return replies.shift()}
  })
  assert.deepEqual(calls.map(c=>c.purpose),['project_manifest','project_manifest','project_file'])
  assert.match(calls[1].prompt.at(-1).content,/literal new result/)
  assert.equal(issues.length,1)
  assert.equal(result.plan.execution.steps[1].target,'42')
  assert.ok(!calls[2].prompt.at(-1).content.includes('#output'))
})

test('fence handling is limited to a response wrapper or an orphaned source closer',()=>{
  const marker=String.fromCharCode(96).repeat(3)
  assert.equal(fileBody(marker+'json\n{}\n'+marker,'data.json'),'{}\n')
  assert.equal(fileBody('[]\n'+marker,'data.json'),'[]\n')
  assert.equal(fileBody('text\n'+marker,'note.md'),'text\n'+marker)
  assert.equal(fileBody('["'+marker+'"]','data.json'),'["'+marker+'"]')
  assert.throws(()=>fileBody(marker+'\npartial','data.json'))
})

test('one nested entry point maps only that directory into the isolated preview',()=>{
  const files={'notes/index.html':'article','notes/assets/font.css':'typography','outside.txt':'outside'}
  assert.deepEqual(previewTree(files),{root:'notes/',assets:{'index.html':'article','assets/font.css':'typography'}})
  assert.equal(previewTree({...files,'second/index.html':'page'}),undefined)
  assert.equal(previewTree({...files,'index.html':'home'}).root,'')
  assert.match(priorInterfaces({'ui/page.html':'<p id="feature-heading"></p>'}),/feature-heading/)
})

test('a truncated call retries just its own file, preserves the first copy and cannot commit partial data',async()=>{
  const calls=[],checkpoints=[],issues=[]
  const replies=[plan(['a.txt','b.txt']),'first',new Error('context_limit'),'second']
  const result=await assembleProject({
    request:[{role:'user',content:'two short notes'}],signal:new AbortController().signal,
    progress(){},issue:s=>issues.push(s),checkpoint:async files=>checkpoints.push(files),
    call:async(purpose,prompt)=>{
      calls.push({purpose,prompt})
      const next=replies.shift()
      if(next instanceof Error)throw next
      return next
    }
  })
  assert.deepEqual(calls.map(c=>c.purpose),['project_manifest','project_file','project_file','project_file'])
  assert.match(calls[3].prompt.at(-1).content,/first/)
  assert.deepEqual(checkpoints,[{'a.txt':'first'},{'a.txt':'first','b.txt':'second'}])
  assert.deepEqual(result.proposal.edits.map(e=>e.content),['first','second'])
  assert.equal(issues.length,1)
})

test('cancellation during a file drops its output and never writes the next file',async()=>{
  const abort=new AbortController(),checkpoints=[]
  let n=0
  await assert.rejects(assembleProject({
    request:[{role:'user',content:'two notes'}],signal:abort.signal,
    progress(){},issue(){},checkpoint:async files=>checkpoints.push(files),
    call:async purpose=>{
      n++
      if(purpose==='project_manifest')return plan(['one.txt','two.txt'])
      abort.abort()
      return 'uncommitted'
    }
  }),{name:'AbortError'})
  assert.equal(n,2)
  assert.equal(checkpoints.length,0)
})

test('backend inference protocol is scoped to projects using the selected service',async()=>{
  const template=JSON.parse(scenario([control,{action:'see',expectedText:'Reviewed'}]))
  for(const usesModel of [false,true]){
    const calls=[]
    await assembleProject({
      request:[{role:'user',content:'Build a local review form.'}],environment:'Local tools',inference:' BUFFERED PROTOCOL',
      signal:new AbortController().signal,progress(){},checkpoint:async()=>{},issue(){},
      call:async(purpose,prompt)=>{
        calls.push([purpose,prompt.map(t=>t.content).join(' ')])
        return purpose==='project_manifest'?
          JSON.stringify({...template,execution:{...template.execution,usesModel}}):'print(42)'
      }
    })
    assert.deepEqual(calls.map(([purpose])=>purpose),['project_manifest','project_file'])
    assert.ok(calls.every(([,p])=>p.includes('Local tools')))
    assert.equal(calls[1][1].includes('BUFFERED PROTOCOL'),usesModel)
  }
})
