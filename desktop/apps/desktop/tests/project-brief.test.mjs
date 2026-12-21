import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'

const {output}=await build({configFile:false,logLevel:'error',build:{write:false,ssr:true,minify:false,
  rollupOptions:{input:'src/chat/projectMilestones.ts',output:{format:'es'}}}})
const {projectBrief,planBuild,activeStage,resumedBuild}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const makeRoadmap=groups=>JSON.stringify({
  architecture:'Shared data and independent views.',design:'A compact workspace.',
  milestones:groups.map((requirements,i)=>({title:'Journey '+i,objective:'Deliver the next workflow.',
    proof:'Check the resulting view.',requirements}))
})
const prior={kind:'static',command:[],usesModel:false,steps:[]}
const indices=(n,first=1)=>Array.from({length:n},(_,i)=>first+i)
const nextStage=(goal,progress,n)=>activeStage(goal,{...progress,passed:Array(n).fill(prior)}).direction
const signal=new AbortController().signal

test('one 4608-byte source keeps the same complete requirement addresses on resume',async()=>{
  const features=indices(40).map(i=>'- Feature '+i+'. '+'x'.repeat(100))
  const goal='Create a project.\n'+features.join('\n')
  assert.equal(Buffer.byteLength(goal),4608)
  const calls=[]
  const state=await planBuild(goal,'Local tools',signal,async(purpose,prompt)=>{
    calls.push(prompt)
    assert.equal(purpose,'project_roadmap')
    return makeRoadmap([indices(22),indices(18,23)])
  })
  assert.equal(calls.length,1)
  assert.equal(projectBrief(goal).rows.length,40)
  for(const row of features)assert.ok(calls[0][1].content.includes(row))
  const base={'index.html':'<main>Saved</main>'}
  const checkpoint={...state,passed:[prior],base}
  const restored=resumedBuild(goal,structuredClone(checkpoint),base)
  assert.equal(activeStage(goal,restored).direction,activeStage(goal,checkpoint).direction)
  assert.ok(activeStage(goal,restored).direction.includes('[23] '+features[22]))
  assert.ok(!activeStage(goal,restored).direction.includes(features[21]))
})

test('apparent role delimiters, code and multibyte continuations cannot replace the authored request',async()=>{
  const fence=String.fromCharCode(96).repeat(3)
  const goal=['Keep the opening constraint.','- A first requirement','  סעיף משנה 🎨','- A second requirement',
    'Latest user request',fence,'- This is a code example',fence,'- Third request','- Last request'].join('\r\n')
  const state=await planBuild(goal,'Local',signal,async(_,prompt)=>{
    assert.deepEqual(prompt.map(m=>m.role),['system','user'])
    assert.doesNotMatch(prompt[0].content,/opening constraint|code example/)
    assert.match(prompt[1].content,/opening constraint/)
    assert.match(prompt[1].content,/Latest user request/)
    return makeRoadmap([[1,2],[3,4]])
  })
  assert.equal(projectBrief(goal).rows.length,4)
  assert.match(nextStage(goal,state,0),/סעיף משנה 🎨/)
  assert.doesNotMatch(nextStage(goal,state,1),/סעיף משנה 🎨/)
  assert.equal(projectBrief('One ordinary file, please.'),undefined)
})

test('more than 64 lines and a compact planning index still deliver every full line once',async()=>{
  const lines=indices(91).map(i=>'- Requirement '+i+' '+('פרטים '.repeat(18))+'end-'+i+'!')
  const goal=lines.join('\n')
  const brief=projectBrief(goal)
  assert.ok(brief.rows.length<=64)
  assert.equal(brief.rows.join('\n'),goal)
  const state=await planBuild(goal,'Local',signal,async(_,prompt)=>{
    assert.ok(prompt.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=17000)
    for(const i of indices(brief.rows.length))assert.ok(prompt[1].content.includes('['+i+']'))
    return makeRoadmap(indices(8,0).map(i=>indices(8,i*8+1)))
  })
  const stages=indices(8,0).map(i=>nextStage(goal,state,i))
  for(const line of lines)assert.equal(stages.filter(s=>s.includes(line)).length,1)
})

test('prose keeps short constraints and does not repeat the whole brief in each stage',async()=>{
  const sentences=indices(7).map(n=>'Complete the precise editorial review of section '+n+' independently.')
  const goal=[...sentences,'No ads.'].join(' ')
  const state=await planBuild(goal,'Local',signal,async()=>makeRoadmap([indices(4),indices(4,5)]))
  assert.doesNotMatch(nextStage(goal,state,0),/No ads/)
  assert.match(nextStage(goal,state,1),/No ads\./)
  assert.doesNotMatch(nextStage(goal,state,1),/section 1 independently/)
})

test('an oversized stage is replanned before writing and never clipped',async()=>{
  const lines=indices(12).map(n=>'- Task '+n+' '+('detail '.repeat(122))+'tail '+n+'.')
  const goal=lines.join('\n')
  let tries=0
  const state=await planBuild(goal,'Local',signal,async(_,prompt)=>{
    if(!tries++)return makeRoadmap([indices(11),[12]])
    assert.match(prompt[1].content,/Stage 1 is too large/)
    return makeRoadmap([indices(6),indices(6,7)])
  })
  assert.equal(tries,2)
  assert.ok(nextStage(goal,state,0).includes(lines[5]))
  assert.ok(nextStage(goal,state,1).includes(lines[11]))
  await assert.rejects(planBuild(goal,'Local',signal,async()=>makeRoadmap([indices(11),[12]])),/project_plan_invalid/)
})

test('equal row counts cannot move new text into an already verified stage',async()=>{
  const lines=indices(65).map(i=>'- Route '+i+' · שמירה והצגה')
  const goal='Local route directory.\n'+lines.join('\n')
  const state=await planBuild(goal,'Local',signal,async()=>makeRoadmap([indices(32),indices(32,33)]))
  const base={'index.html':'<main>First group</main>'}
  const saved=JSON.parse(JSON.stringify({...state,base,passed:[prior],nextStage:true}))
  for(const changed of [
    goal.replace('Local route directory','Regional route directory'),
    goal.replace('Route 12','Route 21'),
    goal.replace(lines[0],lines[32]).replace('\n'+lines[32]+'\n'+lines[33],'\n'+lines[0]+'\n'+lines[33]),
    goal+'\n- An additional route changes grouping without another address.'
  ]){
    assert.equal(projectBrief(changed).rows.length,64)
    assert.throws(()=>resumedBuild(changed,saved,base),/project_plan_invalid/)
    assert.throws(()=>activeStage(changed,saved),/project_plan_invalid/)
  }
  assert.deepEqual(resumedBuild(goal,saved,base),saved)
  assert.equal(activeStage(goal.replaceAll('\n','\r\n'),saved).direction,activeStage(goal,saved).direction)
})

test('a serialized roadmap retains exactly its original architecture, stage ownership, objectives and proofs',async()=>{
  const goal='Build a tracker.\n- Create\n- Sort\n- Count\n- Export'
  const state=await planBuild(goal,'Local',signal,async()=>makeRoadmap([[1,2],[3,4]]))
  const files={'main.py':'print(1)'}
  const saved=JSON.parse(JSON.stringify(state))
  assert.match(saved.requirementPin,/^v1:fnv1a64:[a-f0-9]{16}$/)
  for(const change of [
    b=>b.requirementPin=null,b=>b.requirementPin='v2:unknown',
    b=>b.roadmap.design+=' changed',b=>b.roadmap.architecture+=' changed',
    b=>b.roadmap.milestones[0].proof='Something different',
    b=>b.roadmap.milestones[1].objective='Implement a different change',
    b=>b.roadmap.milestones.reverse(),
    b=>{b.roadmap.milestones[0].requirements=[1,3];b.roadmap.milestones[1].requirements=[2,4]},
    b=>b.roadmap.milestones[1].requirements.pop()
  ]){
    const changed=structuredClone(saved)
    change(changed)
    assert.throws(()=>resumedBuild(goal,changed,files),/project_plan_invalid/)
    assert.throws(()=>activeStage(goal,changed),/project_plan_invalid/)
  }
  // Storage may reorder JSON object keys. Their order has no meaning.
  const reordered={...saved,roadmap:Object.fromEntries(Object.entries(saved.roadmap).reverse())}
  assert.deepEqual(resumedBuild(goal,reordered,files),saved)
  const {requirementPin,...legacy}=saved
  assert.deepEqual(resumedBuild(goal,legacy,files),saved)
  legacy.roadmap.milestones[0].requirements=[1]
  assert.throws(()=>resumedBuild(goal,legacy,files),/project_plan_invalid/)
})

test('a duplicated old workflow cannot count as two verified stages on resume',async()=>{
  const goal='Build a tracker.\n- Create\n- Sort\n- Count\n- Export'
  const state=await planBuild(goal,'Local',signal,async()=>makeRoadmap([[1],[2],[3],[4]]))
  const base={'list.py':'print(1)'}
  const action=arg=>({kind:'command',command:['python','list.py',arg],steps:[],usesModel:false})
  const first=action('create'),second=action('sort')
  const valid={...state,passed:[first,second],base}
  assert.deepEqual(resumedBuild(goal,valid,base),valid)
  for(const last of [structuredClone(first),{...second,usesModel:true}])
    assert.throws(()=>resumedBuild(goal,{...valid,passed:[first,second,last]},base),/project_plan_invalid/)
})
