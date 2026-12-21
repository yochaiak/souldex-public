import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:'workspace-run',platform:'node',plugins:[{
  name:'workspace-run',
  resolveId(id){if(id==='workspace-run'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0workspace-run')return ['orchestration','agent','runtime','continuity','taskContinuity','knowledge','permissions'].map(s=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+s+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(cmd,{message})=>globalThis.workspaceProbe(cmd,message)'
  }
}]})
const result=await bundle.generate({format:'es'})
await bundle.close()
const {execute,watchPermissions,permissionsSnapshot,validatePlan,previousProject,editingHistory,evidenceReview,recall,canReportStatus,unfinished,resumedMathFile,resumedResearchFile,compoundResumeTarget}=await import('data:text/javascript;base64,'+
  Buffer.from(result.output[0].code+'\n//# sourceURL=engine-workflow.test.js').toString('base64'))
function conversation(text){
  return {id:'a'.repeat(32),updated:100,title:'',model:'local',policy:'auto',versions:[],messages:[
    {id:'u',role:'user',mode:'auto',content:text}]}
}
const stamp=Date.now()
const source=(i)=>({url:'https://research'+i+'.edu/sea-level',title:'Sea level observations '+i,
  retrievedAt:stamp,text:'Sea level observation data from tide gauges. Results are reported in millimeters. Measurements at station '+i+' were checked.',links:[]})
const held=(text)=>({role:'assistant',id:'a',content:text,model:'local',state:'stopped'})
const graph={steps:[{tool:'research',argument:'sea level'},{tool:'writing',argument:''}],scope:'structure',format:'pptx'}

test('untrusted task plans do not introduce unknown tools, modes or commands',()=>{
  assert.deepEqual(validatePlan(JSON.stringify(graph)),graph)
  const broad={...graph,steps:['research','photo','math','inspect','read','recall','writing','chat'].map(tool=>({tool,argument:''}))}
  assert.deepEqual(validatePlan(JSON.stringify(broad)),broad)
  for(const plan of [{steps:[]},{scope:'global'},{format:'command'},{steps:[{tool:'shell',argument:'x'}]},
    {steps:[{tool:'research',argument:'x\ncmd'}]},{steps:Array(8).fill(graph.steps[0])}]){
    assert.throws(()=>validatePlan(JSON.stringify({...graph,...plan})))
  }
})

test('interruptions preserve the user objective and exclude incomplete statements',()=>{
  const c=conversation('Keep all original headings and calculate the totals')
  c.messages.push(held('Unverified total was 712'),{id:'second',role:'user',content:'Continue'})
  const turns=editingHistory(c)
  assert.equal(turns[0].id,'u')
  assert.equal(turns.length,2)
  assert.ok(turns.every(m=>!m.content.includes('712')))
  assert.equal(editingHistory({...c,editBoundary:2})[0].id,'second')
})

test('previous project reopening stays within the original owner and live cutoff',()=>{
  const chat=conversation('Make a chart')
  const v={id:'v',created:40,owner:chat.id,files:{'index.html':'ok'},hash:'b'.repeat(64)}
  const c={...chat,versions:[v],selected:'v'}
  assert.equal(previousProject([c],'Continue working on the previous project.'),c)
  assert.equal(previousProject([c],'תמשיך את הפרויקט הקודם'),c)
  assert.equal(previousProject([c],'What was the previous project?'),undefined)
  assert.equal(previousProject([{...c,cutoff:45}],'Resume the last project'),undefined)
  assert.equal(previousProject([{...c,origin:'other'}],'Resume the last project'),undefined)
})

test('citation checking rejects unsupported numeric claims and memory invalidates stale pages',()=>{
  const page=source(7)
  const review=evidenceReview('## Findings\nRecorded at station 7 [S1].\nRecorded at station 88 [S1].',[page])
  assert.equal(review.supported,1)
  assert.deepEqual(review.unsupported,['88'])
  const c=conversation('Check the water')
  c.messages.push({role:'assistant',state:'done',id:'a',content:'Water levels [S1]',web:[page]},
    {role:'user',id:'b',content:'Sea level observations'})
  assert.match(recall(c,'sea level observations',1800),/research7.edu/)
  page.retrievedAt-=8*86400000
  assert.equal(recall(c,'sea level observations',1800),'')
  page.retrievedAt=stamp
  assert.equal(recall({...c,policy:'off'},'sea level observations',1800),'')
})

test('compound research passes checked evidence into a saved presentation and resumes offline',async t=>{
  const c=conversation('Research sea level observations and make a presentation with a chart.')
  const invoked=[],checkpoints=[]
  let memory={}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    if(!m)throw Error('unavailable')
    invoked.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',tools:{publicWeb:true,office:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'ask',isolated:true}
    if(m.op==='generate'){
      const text=m.purpose==='orchestrate'?JSON.stringify(graph):'# Sea level\n\n## Gauges\n- Water at station 1 [S1].\n\n## Comparison\n- Water at station 2 [S2].'
      return {text,type:'done',inputTokens:10,outputTokens:10}
    }
    if(m.op==='web_search')return [source(1),source(2)]
    if(m.op==='web_read')return m.value.includes('research1')?source(1):source(2)
    if(m.op==='write_document')return {name:'Sea level.pptx',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=()=>execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},evidence:d=>{memory={...memory,...d}},
    savePlan:async()=>{checkpoints.push(structuredClone(memory))}})
  const result=await run()
  assert.equal(result.writing?.format,'pptx')
  assert.equal(result.web.length,2)
  assert.deepEqual(result.writing.media.chart.values,[1,1])
  assert.match(result.writing.body,/research1.edu/)
  assert.equal(memory.objective.phase,'complete')
  const ready=checkpoints.find(item=>item.web?.length)
  assert.ok(ready)
  c.messages.push({...held(''),...ready},{role:'user',id:'r',mode:'auto',content:'Continue'})
  for(const state of ['stopped','done']){
    c.messages[1].state=state
    if(state==='done')c.messages[1].objective.phase='partial'
    invoked.length=0
    memory={}
    const restored=await run()
    assert.equal(restored.writing?.format,'pptx')
    assert(!invoked.some(m=>m.op.startsWith('web_')))
    assert.ok(memory.objective.completed.includes('research'))
    assert(!memory.soulOutcomes.some(e=>e.tool==='research'))
  }
  const restarted=checkpoints.at(-1)
  assert.equal(restarted.objective.resumeOf,'u')
  c.messages.push({...held(''),...restarted},{role:'user',id:'r2',mode:'auto',content:'Continue',localOnly:true})
  invoked.length=0
  const again=await run()
  assert.equal(again.writing.format,'pptx')
  assert.match(JSON.stringify(invoked.find(m=>m.purpose==='writing').messages),/Research sea level observations/)
  assert(!invoked.some(m=>m.op.startsWith('web_')))
})

test('a research export retains the competing quoted figures and both original references',async t=>{
  const c=conversation('Research sea level observations and prepare a presentation.')
  const pages=[{...source(1),text:'Sea level was 10 mm in 2025.'},{...source(2),text:'Sea level was measured at 12 mm in 2025.'}]
  const invoked=[],checkpoints=[]
  let memory={}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    invoked.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',tools:{publicWeb:true,office:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'ask',isolated:true}
    if(m.op==='generate')return {type:'done',inputTokens:10,outputTokens:10,text:m.purpose==='orchestrate'?
      JSON.stringify(graph):'# Sea level\n\n## Findings\n- Sea level was 10 mm in 2025 [S1].'}
    if(m.op==='web_search')return pages
    if(m.op==='web_read')return pages.find(p=>p.url===m.value)
    if(m.op==='write_document')return {name:'Sea level.pptx',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=()=>execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},
    evidence:d=>{memory={...memory,...d}},savePlan:async()=>{checkpoints.push(structuredClone(memory))}})
  const result=await run()
  assert.equal(result.writing?.format,'pptx')
  assert.match(result.writing.body,/“Sea level was 10 mm in 2025\.” \[1\]/)
  assert.match(result.writing.body,/“Sea level was measured at 12 mm in 2025\.” \[2\]/)
  assert.match(result.writing.body,/research1\.edu/)
  assert.match(result.writing.body,/research2\.edu/)
  assert.match(result.content,/Figures that differ across sources/)
  assert.equal(invoked.filter(m=>m.op==='generate'&&m.purpose==='writing').length,1)
  assert.equal(invoked.filter(m=>m.op==='verify_document').length,1)
  const ready=checkpoints.find(item=>item.web?.length)
  c.messages.push({...held(''),...ready},{role:'user',id:'resume',mode:'auto',content:'Continue',localOnly:true})
  invoked.length=0
  const restored=await run()
  assert.equal(restored.writing.body,result.writing.body)
  assert(!invoked.some(m=>m.op.startsWith('web_')))
})

function liveTools(t,steps,answer){
  const calls=[]
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    calls.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',tools:{publicWeb:true,commons:true,office:true,math:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate'&&m.purpose==='orchestrate')
      return {type:'done',text:JSON.stringify({steps,scope:'structure',format:'none'}),inputTokens:1,outputTokens:1}
    return answer(m)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=async c=>{
    let receipt={}
    const result=await execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},
      evidence:e=>{receipt={...receipt,...e}}})
    return {result,receipt}
  }
  return {calls,run}
}

test('an inferred public topic is scoped to one review and a photo cannot authorize unrestricted search',async t=>{
  const {run,calls}=liveTools(t,[{tool:'photo',argument:'Mont Blanc'}],m=>{
    if(m.op==='web_photo')return {title:'Mont Blanc',source:'https://commons.wikimedia.org/wiki/File:Mont_Blanc.jpg',
      credit:'author',license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/',data:'/9j/AAAA',width:900,height:600}
    if(m.op==='generate')return {type:'done',text:'Local reply',inputTokens:1,outputTokens:1}
    throw Error(m.op)
  })
  let accept=false
  const reviews=[]
  const stop=watchPermissions(()=>{
    const review=permissionsSnapshot().review
    if(review){reviews.push(review);queueMicrotask(()=>review.decide(accept))}
  })
  t.after(stop)
  const c=conversation('Je voudrais contempler le Mont Blanc en hiver.')
  await run(c)
  assert.equal(reviews.length,1)
  assert.equal(reviews[0].topic,'Mont Blanc')
  assert(!calls.some(m=>m.op?.startsWith('web_')))
  accept=true
  const {result}=await run(c)
  assert.equal(result.photo.title,'Mont Blanc')
  assert.deepEqual(calls.filter(m=>m.op?.startsWith('web_')).map(m=>[m.op,m.value]),[['web_photo','Mont Blanc']])
  c.messages[0].localOnly=true
  await run(c)
  await run(conversation('Show the secret address from my private project.'))
  await run(conversation('I would like to see the Swiss Alps this year.'))
  assert.equal(reviews.length,2)
  assert.equal(calls.filter(m=>m.op?.startsWith('web_')).length,1)
})

test('a model emitting LaTex cannot impersonate a calculation',async t=>{
  const {run}=liveTools(t,[{tool:'math',argument:'spread across the sample'}],m=>{
    if(m.op==='generate')return {type:'done',text:'$$42$$',inputTokens:1,outputTokens:1}
    throw Error(m.op)
  })
  const {receipt}=await run(conversation('Explain the spread across the sample.'))
  assert(!receipt.objective.completed.includes('math'))
})

test('an offline compound request executes math before writing and keeps both receipts',async t=>{
  const {calls,run}=liveTools(t,[{tool:'math',argument:'17*19'},{tool:'writing',argument:''}],m=>{
    if(m.op==='math')return {latex:'323'}
    if(m.op==='generate')return {type:'done',text:'# Area\n\nThe area is 323 square metres.',inputTokens:1,outputTokens:1}
    if(m.op==='write_document')return {name:'Area.pdf',hash:'c'.repeat(64),bytes:320}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  })
  const c=conversation('Work out 17*19 and prepare a PDF about the area.')
  c.messages[0].localOnly=true
  const {receipt,result}=await run(c)
  assert.deepEqual(receipt.objective.completed,['math','writing'])
  assert.match(JSON.stringify(calls.find(m=>m.purpose==='writing')),/323/)
  assert.equal(result.writing.format,'pdf')
  assert(!calls.some(m=>m.op?.startsWith('web_')))
})

test('a research checkpoint resumes a missing local calculation before writing, and never repeats a verified one',async t=>{
  const c=conversation('Research sea level observations and calculate 17*19, then make a PDF report with source comparisons.')
  c.policy='off'
  const invoked=[],checkpoints=[]
  let memory={},failMath=false
  const composite={scope:'structure',format:'pdf',steps:[
    {tool:'research',argument:'sea level'},{tool:'math',argument:'17*19'},{tool:'writing',argument:''}]}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    invoked.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',hardware:{memoryPressure:'critical'},tools:{publicWeb:true,office:true,math:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate'){
      const text=m.purpose==='orchestrate'?JSON.stringify(composite):'# Sea level\n\n## Gauges\n- Water at station 1 [S1].\n\n## Comparison\n- Water at station 2 [S2].'
      return {text,type:'done',inputTokens:10,outputTokens:10}
    }
    if(m.op==='web_search')return [source(1),source(2)]
    if(m.op==='web_read')return m.value.includes('research1')?source(1):source(2)
    if(m.op==='math'){
      assert.equal(m.request.expression,'17*19')
      return failMath?{error:'domain'}:{latex:'323'}
    }
    if(m.op==='write_document')return {name:'Sea level.pdf',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  async function run(stop){
    const controller=new AbortController()
    memory={}
    return execute(c,'en',{signal:controller.signal,phase(){},delta(){},evidence:d=>{memory={...memory,...d}},
      savePlan:async()=>{
        checkpoints.push(structuredClone(memory))
        if(stop?.(memory))controller.abort()
      }})
  }
  const pauseAfterResearch=m=>m.objective.completed.includes('research')&&!m.objective.completed.includes('math')
  await assert.rejects(run(pauseAfterResearch),error=>error.name==='AbortError')
  assert.ok(!invoked.some(m=>m.op==='math'||m.op==='write_document'))
  const first=checkpoints.at(-1)
  assert.deepEqual(first.objective.completed,['research'])
  assert.equal(first.objective.mathRequest,'17*19')
  c.messages.push({...held(''),...first},{role:'user',id:'r',mode:'auto',content:'Continue',localOnly:true})
  const saved=structuredClone(c.messages)
  c.messages.at(-1).mode='chat'
  invoked.length=0
  await run()
  assert.ok(!invoked.some(m=>m.op.startsWith('web_')||m.op==='math'||m.op==='write_document'))
  // Older unfinished checkpoints have no exact operand to replay. A
  // modified operand must also remain unverified without producing a file.
  for(const invalid of [undefined,'2+2']){
    c.messages=structuredClone(saved)
    c.messages[1].objective.mathRequest=invalid
    invoked.length=0
    const unresolved=await run()
    assert.equal(unresolved.writing,undefined)
    assert.equal(memory.objective.phase,'partial')
    assert.match(unresolved.content,/calculation still needs verification/)
    assert.ok(!invoked.some(m=>m.op.startsWith('web_')||m.op==='math'||m.op==='write_document'))
  }
  c.messages=saved
  failMath=true
  invoked.length=0
  const failed=await run()
  assert.equal(failed.writing,undefined)
  assert.equal(memory.objective.phase,'partial')
  assert.deepEqual(memory.objective.failed,['math'])
  assert.equal(invoked.filter(m=>m.op==='math').length,1)
  assert.ok(!invoked.some(m=>m.op.startsWith('web_')||m.op==='write_document'))
  c.messages.push({...held(''),...memory,id:'a2',state:'done'},{role:'user',id:'r2',mode:'auto',content:'Continue',localOnly:true})
  failMath=false
  invoked.length=0
  // Stop again, this time after the missing calculation is actually done.
  await assert.rejects(run(m=>m.objective.completed.includes('math')),error=>error.name==='AbortError')
  assert.equal(invoked.filter(m=>m.op==='math').length,1)
  assert.ok(!invoked.some(m=>m.op.startsWith('web_')||m.op==='write_document'))
  const second=checkpoints.at(-1)
  assert.equal(second.objective.resumeOf,'u')
  assert.deepEqual(second.objective.completed,['research','math'])
  assert.match(second.objective.calculation,/323/)
  c.messages.push({...held(''),...second,id:'a3'},{role:'user',id:'r3',mode:'auto',content:'Continue',localOnly:true})
  invoked.length=0
  const done=await run()
  assert.equal(done.writing.format,'pdf')
  assert.ok(!invoked.some(m=>m.op.startsWith('web_')||m.op==='math'))
  assert.match(JSON.stringify(invoked.find(m=>m.purpose==='writing').messages),/323/)
  assert.deepEqual(memory.objective.completed,['research','math','writing'])
  assert.equal(memory.objective.phase,'complete')
})

test('an acquisition checkpoint resumes a compound task with fresh scoped approval and preserves its verified calculation',async t=>{
  let c=conversation('Research sea level observations and calculate 17*19, then prepare a PDF report.')
  c.policy='off'
  const calls=[],reviews=[]
  let receipt={},allow=false,unavailable=true
  const composite={scope:'structure',format:'pdf',steps:[
    {tool:'research',argument:'sea level'},{tool:'math',argument:'17*19'},{tool:'writing',argument:''}]}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    calls.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',hardware:{memoryPressure:'critical'},tools:{publicWeb:true,office:true,math:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate')return {type:'done',text:m.purpose==='orchestrate'?JSON.stringify(composite):
      '# Sea level\n\n## Gauges\n- Water at station 1 [S1].\n\n## Comparison\n- Water at station 2 [S2].',inputTokens:10,outputTokens:10}
    if(m.op==='web_search')return unavailable?[]:[source(1),source(2)]
    if(m.op==='web_read')return m.value.includes('research1')?source(1):source(2)
    if(m.op==='math'){assert.equal(m.request.expression,'17*19');return {latex:'323'}}
    if(m.op==='write_document')return {name:'Sea level.pdf',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  }
  const unwatch=watchPermissions(()=>{
    const review=permissionsSnapshot().review
    if(review){reviews.push(review.topic);queueMicrotask(()=>review.decide(allow))}
  })
  t.after(()=>{unwatch();delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=async stop=>{
    const controller=new AbortController()
    receipt={}
    return execute(c,'en',{signal:controller.signal,phase(){},delta(){},evidence:d=>{receipt={...receipt,...d}},
      savePlan:async()=>{if(stop?.(receipt))controller.abort()}})
  }
  const append=(id,result,state='done')=>{
    c.messages.push({...result,...receipt,id,role:'assistant',model:c.model,state})
    c=JSON.parse(JSON.stringify(c))
  }
  const resume=(id,localOnly=false)=>c.messages.push({id,role:'user',mode:'auto',content:'Continue',localOnly})
  await assert.rejects(run(m=>!!m.objective.researchRequest),e=>e.name==='AbortError')
  assert.deepEqual(receipt.objective.completed,[])
  const request=receipt.objective.researchRequest
  assert.equal(request.kind,'search')
  assert.ok(!calls.some(m=>m.op.startsWith('web_')||m.op==='math'||m.op==='write_document'))
  append('initial-stop',{content:''},'stopped')
  assert.deepEqual(compoundResumeTarget(c),{i:1,needsResearch:true})
  for(const mutate of [x=>x.origin='different',x=>x.model='other',x=>x.messages[1].objective.owner='other',
    x=>x.messages[1].objective.researchRequest.query='unapproved replacement',x=>x.messages[1].objective.mathRequest='99*99',
    x=>x.messages[1].objective.completed=['research'],x=>x.editBoundary=2]){
    const changed=structuredClone(c);mutate(changed)
    assert.equal(resumedResearchFile(changed,1),undefined,String(mutate))
    assert.equal(compoundResumeTarget(changed),undefined,String(mutate))
  }
  c.messages.push({id:'progress',role:'user',content:'Status?',mode:'auto'})
  const status=await run()
  assert.equal(status.taskStatusOf,'initial-stop')
  assert.match(status.content,/0 of 3 actions verified/)
  append('progress-answer',status)
  assert.deepEqual(compoundResumeTarget(c),{i:1,needsResearch:true})
  for(const [id,offline] of [['offline',true],['denied',false]]){
    calls.length=0
    resume(id,offline)
    const result=await run()
    assert.equal(result.writing,undefined)
    assert.match(result.content,/kept the task paused/)
    assert.ok(!calls.some(m=>m.op.startsWith('web_')||m.op==='math'||m.op==='write_document'||m.op==='generate'))
    append(id+'-answer',result)
  }
  assert.equal(reviews.length,1)
  assert.equal(reviews[0],[request.query,request.retry].filter(Boolean).join(' · '))
  allow=true
  calls.length=0
  resume('failed-network')
  const failure=await run()
  assert.equal(failure.writing,undefined)
  assert.equal(receipt.objective.phase,'partial')
  assert.ok(calls.some(m=>m.op==='web_search'&&m.value===request.query))
  assert.equal(calls.filter(m=>m.op==='math').length,1)
  assert.deepEqual(receipt.objective.completed,['math'])
  assert.match(receipt.objective.calculation,/323/)
  append('failed-network-answer',failure)
  unavailable=false
  calls.length=0
  resume('successful-network')
  await assert.rejects(run(m=>m.objective.completed.includes('research')),e=>e.name==='AbortError')
  assert.ok(!calls.some(m=>m.op==='math'||m.op==='write_document'))
  append('successful-network-stop',{content:''},'stopped')
  assert.deepEqual(compoundResumeTarget(c),{i:c.messages.length-1,needsResearch:false})
  calls.length=0
  resume('file',true)
  const result=await run()
  assert.equal(result.writing?.format,'pdf')
  assert.match(result.writing.body,/research1\.edu/)
  assert.equal(receipt.objective.phase,'complete')
  assert.ok(!calls.some(m=>m.op==='math'||m.op.startsWith('web_')))
  assert.equal(reviews.length,3)
})

test('resuming an interrupted authored page request reviews those addresses and does not search for other pages',async t=>{
  const pages=[source(1),source(2)]
  const c=conversation('Read '+pages.map(p=>p.url).join(' and ')+' and prepare a PDF report.')
  c.policy='off'
  let receipt={},stop=true
  const calls=[],reviews=[]
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    calls.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',tools:{publicWeb:true,office:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate')return {type:'done',text:m.purpose==='orchestrate'?JSON.stringify({...graph,format:'pdf'}):
      '# Sea level\n\n- Water at station 1 [S1].\n- Water at station 2 [S2].',inputTokens:10,outputTokens:10}
    if(m.op==='web_read')return pages.find(p=>p.url===m.value)
    if(m.op==='write_document')return {name:'Sea level.pdf',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:true}
    throw Error(m.op)
  }
  const unwatch=watchPermissions(()=>{
    const review=permissionsSnapshot().review
    if(review){reviews.push(review.topic);queueMicrotask(()=>review.decide(true))}
  })
  t.after(()=>{unwatch();delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=async()=>{
    const controller=new AbortController()
    receipt={}
    return execute(c,'en',{signal:controller.signal,phase(){},delta(){},evidence:d=>{receipt={...receipt,...d}},
      savePlan:async()=>{if(stop&&receipt.objective.researchRequest)controller.abort()}})
  }
  await assert.rejects(run(),e=>e.name==='AbortError')
  assert.deepEqual(receipt.objective.researchRequest,{kind:'read',urls:pages.map(p=>p.url),investigate:false})
  assert(!calls.some(m=>m.op.startsWith('web_')))
  c.messages.push({...held(''),...JSON.parse(JSON.stringify(receipt))},{id:'resume-pages',role:'user',mode:'auto',content:'Continue'})
  calls.length=0
  stop=false
  const result=await run()
  assert.equal(result.writing?.format,'pdf')
  assert.deepEqual(reviews,[pages.map(p=>p.url).join(' · ')])
  assert.deepEqual(calls.filter(m=>m.op.startsWith('web_')).map(m=>[m.op,m.value]),pages.map(p=>['web_read',p.url]))
})


test('read-only status receipts preserve an interrupted compound objective across reload and many follow-ups',async t=>{
  let c=conversation('Research sea level observations and calculate 17*19, then make a PDF report with source comparisons.')
  c.policy='off'
  let receipt={},failWrite=false
  const invoked=[]
  const composite={scope:'structure',format:'pdf',steps:[
    {tool:'research',argument:'sea level'},{tool:'math',argument:'17*19'},{tool:'writing',argument:''}]}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    invoked.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',hardware:{memoryPressure:'critical'},tools:{publicWeb:true,office:true,math:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate')return {type:'done',text:m.purpose==='orchestrate'?JSON.stringify(composite):
      m.purpose==='writing'?'# Sea level\n\n## Gauges\n- Water at station 1 [S1].\n\n## Comparison\n- Water at station 2 [S2].':'An unrelated reply.',inputTokens:10,outputTokens:10}
    if(m.op==='web_search')return [source(1),source(2)]
    if(m.op==='web_read')return m.value.includes('research1')?source(1):source(2)
    if(m.op==='math')return {latex:'323'}
    if(m.op==='write_document')return {name:'Sea level.pdf',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:!failWrite}
    throw Error(m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  const run=async stop=>{
    const controller=new AbortController()
    receipt={}
    return execute(c,'en',{signal:controller.signal,phase(){},delta(){},evidence:d=>{receipt={...receipt,...d}},
      savePlan:async()=>{if(stop?.(receipt))controller.abort()}})
  }
  await assert.rejects(run(m=>m.objective.completed.includes('math')),e=>e.name==='AbortError')
  assert.deepEqual(receipt.objective.completed,['research','math'])
  const stopped={...held(''),...receipt,model:c.model}
  c.messages.push(stopped)
  // Match the controller's persisted message and the JSON journal round trip.
  c=JSON.parse(JSON.stringify(c))
  invoked.length=0
  for(const [i,text] of ['Status?','What is the progress?','מה הסטטוס?','Any progress?','Status update','How much is left?'].entries()){
    assert.equal(canReportStatus(c,text,[]),true)
    c.messages.push({id:'q'+i,role:'user',mode:'auto',content:text})
    const out=await run()
    assert.equal(out.taskStatusOf,stopped.id)
    assert.match(out.content,i===2?/2 מתוך 3/:/2 of 3 actions verified/)
    assert.deepEqual([out.inputTokens,out.outputTokens],[0,0])
    c.messages.push({...out,role:'assistant',id:'status'+i,state:'done',model:c.model,calls:[]})
    c=JSON.parse(JSON.stringify(c))
  }
  assert(!invoked.some(m=>m.op==='generate'||m.op==='math'||m.op.startsWith('web_')||m.op==='write_document'))
  const pending={id:'retry',role:'user',mode:'auto',content:'Continue',localOnly:true}
  for(const change of [x=>x.messages[1].objective.owner='other',x=>x.messages[1].model='different',
    x=>x.messages.at(-1).taskStatusOf='unrelated',x=>x.messages.at(-1).content='An unrelated reply.',
    x=>x.messages.at(-1).inputTokens=10,x=>x.messages.at(-1).objective={steps:[]},
    x=>x.messages.at(-2).attachments=[{name:'note',text:'next'}],
    x=>x.editBoundary=2,x=>x.selected='different',x=>x.writingId='different']){
    const stale=structuredClone(c)
    change(stale)
    assert.equal(canReportStatus(stale,'Status?',[]),false,String(change))
    stale.messages.push(pending)
    assert.equal(unfinished(stale),undefined,String(change))
  }
  c.messages.push(pending)
  assert.equal(unfinished(c)?.id,'u')
  // A failed file verification also leaves a resumable partial objective.
  failWrite=true
  const failed=await run()
  assert.equal(failed.writing,undefined)
  assert.equal(receipt.objective.phase,'partial')
  assert.deepEqual(receipt.objective.failed,['writing'])
  c.messages.push({...failed,...receipt,role:'assistant',id:'retry-a',state:'done',model:c.model},
    {id:'fail-q',role:'user',mode:'auto',content:'Status?'})
  const progress=await run()
  assert.equal(progress.taskStatusOf,'retry-a')
  assert.match(progress.content,/The task is incomplete.*2 of 3 actions verified/)
  c.messages.push({...progress,role:'assistant',id:'fail-a',state:'done',model:c.model,calls:[]},
    {...pending,id:'last-retry'})
  c=JSON.parse(JSON.stringify(c))
  failWrite=false
  const result=await run()
  assert.equal(result.writing.format,'pdf')
  assert.deepEqual(receipt.objective.completed,['research','math','writing'])
  assert.equal(receipt.objective.resumeOf,'u')
  assert.match(JSON.stringify(invoked.find(m=>m.purpose==='writing').messages),/323/)
  assert(!invoked.some(m=>m.op==='math'||m.op.startsWith('web_')))
})


test('an offline calculation failure blocks dependent writing and the original PDF resumes from a durable checkpoint',async t=>{
  let c=conversation('Work out 17*19 and prepare a PDF report about the area.')
  c.policy='off'
  c.messages[0].localOnly=true
  const invoked=[],checkpoints=[]
  let memory={},failMath=true,failWrite=false
  const graph={scope:'structure',format:'pdf',steps:[{tool:'math',argument:'17*19'},{tool:'writing',argument:''}]}
  globalThis.isTauri=true
  globalThis.workspaceProbe=async(cmd,m)=>{
    invoked.push(m)
    if(m.op==='capabilities')return {version:'1',platform:'test',tools:{office:true,math:true}}
    if(m.op==='models')return {models:['local']}
    if(m.op==='permissions')return {mode:'auto',isolated:true}
    if(m.op==='generate')return {type:'done',text:m.purpose==='orchestrate'?JSON.stringify(graph):
      m.purpose==='writing'?'# Area\n\nThe area is 323 square metres.':'A new conversation reply.',inputTokens:10,outputTokens:10}
    if(m.op==='math'){
      assert.equal(m.request.expression,'17*19')
      return failMath?{error:'domain'}:{latex:'323'}
    }
    if(m.op==='write_document')return {name:'Area.pdf',hash:'c'.repeat(64),bytes:220}
    if(m.op==='verify_document')return {matches:!failWrite}
    throw Error(m.op)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.workspaceProbe})
  async function run(stop){
    const controller=new AbortController()
    memory={}
    return execute(c,'en',{signal:controller.signal,phase(){},delta(){},evidence:d=>{memory={...memory,...d}},
      savePlan:async()=>{
        checkpoints.push(structuredClone(memory))
        if(stop?.(memory))controller.abort()
      }})
  }
  const failed=await run()
  assert.equal(failed.writing,undefined)
  assert.deepEqual(memory.objective.failed,['math'])
  assert.equal(memory.objective.phase,'partial')
  assert(!invoked.some(m=>m.purpose==='writing'||m.op==='write_document'))
  assert.ok(checkpoints.some(m=>m.objective.failed.includes('math')))
  c.messages.push({...failed,...memory,id:'failed',role:'assistant',model:c.model,state:'done'},
    {id:'progress',role:'user',mode:'auto',content:'Status?'})
  c=JSON.parse(JSON.stringify(c))
  const status=await run()
  assert.equal(status.taskStatusOf,'failed')
  assert.match(status.content,/0 of 2 actions verified/)
  c.messages.push({...status,id:'status-a',role:'assistant',model:c.model,state:'done',calls:[]},
    {id:'retry',role:'user',mode:'auto',content:'Continue',localOnly:true})
  failMath=false
  invoked.length=0
  await assert.rejects(run(m=>m.objective.completed.includes('math')),e=>e.name==='AbortError')
  assert.equal(invoked.filter(m=>m.op==='math').length,1)
  assert(!invoked.some(m=>m.purpose==='writing'||m.op==='write_document'))
  const checkpoint=checkpoints.at(-1)
  assert.equal(checkpoint.objective.resumeOf,'u')
  assert.match(checkpoint.objective.calculation,/323/)
  c.messages.push({...held(''),...checkpoint,id:'paused',model:c.model},{id:'resume',role:'user',mode:'auto',content:'Continue'})
  c=JSON.parse(JSON.stringify(c))
  const good=structuredClone(c)
  for(const change of [x=>x.messages.at(-2).objective.mathRequest='2+2',
    x=>x.messages.at(-2).objective.owner='other',x=>x.messages.at(-2).model='other',
    x=>x.messages.at(-2).objective.format='docx',x=>x.messages.at(-2).objective.resumeOf='progress',
    x=>x.messages[2].content='Write a different report.',x=>x.editBoundary=2]){
    const invalid=structuredClone(good)
    change(invalid)
    assert.equal(resumedMathFile(invalid,invalid.messages.length-2),undefined,String(change))
  }
  // A failed publisher also leaves the checked calculation available.
  failWrite=true
  invoked.length=0
  await assert.rejects(run(),/writing_failed/)
  assert.deepEqual(memory.objective.failed,['writing'])
  assert.equal(memory.objective.phase,'partial')
  assert(!invoked.some(m=>m.op==='math'||m.op?.startsWith('web_')||m.purpose==='orchestrate'))
  assert.match(JSON.stringify(invoked.find(m=>m.purpose==='writing').messages),/Work out 17\*19 and prepare a PDF report/)
  assert.match(JSON.stringify(invoked.find(m=>m.purpose==='writing').messages),/323/)
  c.messages.push({...held(''),...memory,id:'write-failed',state:'error',model:c.model},
    {id:'resume2',role:'user',mode:'auto',content:'Continue'})
  c=JSON.parse(JSON.stringify(c))
  const changed=structuredClone(c)
  changed.messages.at(-2).objective.calculation='Conflicting result 42'
  assert.equal(resumedMathFile(changed,changed.messages.length-2),undefined)
  changed.messages.pop()
  assert.equal(canReportStatus(changed,'Status?',[]),false)
  failWrite=false
  invoked.length=0
  const done=await run()
  assert.equal(done.writing.format,'pdf')
  assert.deepEqual(memory.objective.completed,['math','writing'])
  assert.equal(memory.objective.resumeOf,'u')
  assert.equal(memory.objective.phase,'complete')
  assert.match(done.writing.body,/323/)
  assert(!invoked.some(m=>m.op==='math'||m.op?.startsWith('web_')||m.purpose==='orchestrate'))
})
