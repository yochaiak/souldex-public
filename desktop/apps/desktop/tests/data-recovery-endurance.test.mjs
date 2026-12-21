// Exercise the chat executor and the installed local analysis worker together.
// Only model replies, permissions, pressure readings and the grant broker are
// scripted. For native SOUL replay, set SOULDEX_DATA_TEST_BINARY to a Rust
// test harness with soul::tests::offline_replay (never the desktop executable).
import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const rust=process.env.SOULDEX_DATA_TEST_BINARY
const installed=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
const local={skip:!installed&&'Local data worker dependencies unavailable'}
let api
before(async()=>{
  if(!installed)return
  if(rust)assert.ok(readFileSync(rust).includes('SOUL_RESULT='),'Expected a desktop Rust test harness')
  const bundle=await rolldown({input:'recovery',platform:'node',plugins:[{
    name:'recovery-transport',
    resolveId:id=>id==='recovery'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','soulPolicy','dataPolicy'].map(name=>
        'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat/'+name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{};export const invoke=(...a)=>globalThis.recoveryCommand(...a)'
    }
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  globalThis.isTauri=true
  api=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=recovery.mjs').toString('base64'))
})
after(()=>{delete globalThis.isTauri;delete globalThis.recoveryCommand})

const csv='seq,Region,Revenue,Cost\n1,East,10,1\n2,West,77,10\n3,East,23,3\n4,West,100,5\n'
const grant={id:'b'.repeat(32),version:'c'.repeat(64),name:'sales.csv',bytes:Buffer.byteLength(csv),files:1}
const checks='Perform separate queries:\n1. Count rows.\n2. Sum Revenue.\n3. Count rows where seq > 2.'
const question='Investigate the revenue and cost figures for East and West.'
const claim=(text,...steps)=>({text,steps,ids:[]})
const correct=[claim('East revenue was 33',1),claim('West revenue was 177',2)]
const regional=[['East','33','4'],['West','177','15']]

function session(t,{failQuery,failModel,changed,findings=correct,corrupt}={}){
  const dir=mkdtempSync(join(tmpdir(),'souldex-recovery-'))
  const file={...grant,path:join(dir,grant.name)}
  writeFileSync(file.path,csv)
  const c={id:'a'.repeat(32),policy:'auto',model:'fixture',datasets:[grant],versions:[],messages:[]}
  const log=[],queries=[],errors=[],prompts=[],votes=[],unexpected=[],calls=[]
  const reject=why=>{unexpected.push(why);throw Error(why)}
  t.mock.method(globalThis,'fetch',()=>reject('network'))
  t.after(()=>{
    rmSync(dir,{recursive:true,force:true})
    assert.deepEqual(unexpected,[])
    assert.ok(!JSON.stringify(prompts).includes(dir))
  })
  let step=0
  globalThis.recoveryCommand=async(cmd,{message:m,events,observation})=>{
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'fixture',tools:{data:true,publicWeb:true}}
    if(cmd==='studio'&&m.op==='data_pressure'){
      log.push('probe')
      return {memoryPressure:'normal'}
    }
    if(cmd==='context_state'){
      if(!rust)return {ok:false}
      const text=execFileSync(rust,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
        {encoding:'utf8',input:JSON.stringify({op:'context',observation})+'\n',timeout:5000})
      const answer=JSON.parse(text.match(/SOUL_RESULT=(.*)/)[1])
      if(observation.channels.length===1)votes.push([observation.channels,answer.states[0].vote])
      return answer
    }
    if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
    if(cmd==='infer'&&m.op==='generate'){
      log.push(m.purpose)
      prompts.push(structuredClone(m))
      if(prompts.length===failModel)return {type:'error',error:'data_model_pressure',inputTokens:8,outputTokens:1}
      let reply
      if(m.purpose==='data_step'&&step<2){
        const region=regional[step++][0]
        reply={title:region,terms:'',program:'',action:step===1?'explore':'finish',
          sql:"SELECT Region, sum(Revenue) AS Revenue, sum(Cost) AS Cost FROM t0 WHERE Region = '"+region+"' GROUP BY Region"}
      }else if(m.purpose==='data_conclude')reply={findings}
      else return reject(m.purpose)
      return {type:'done',text:JSON.stringify(reply),inputTokens:10,outputTokens:10}
    }
    if(cmd!=='data'||m.owner!==c.id||m.sources.length!==1||m.sources[0]!==grant.id)return reject(cmd+'.'+m?.op)
    log.push(m.op)
    if(m.op==='list')return changed?[{...grant,version:'d'.repeat(64)}]:[grant]
    if(m.versions.length!==1||m.versions[0]!==grant.version)return reject('scope')
    if(m.op==='query')queries.push(structuredClone(m))
    else if(m.op!=='inspect')return reject('operation')
    // The actual worker rejects <64 MiB at admission without allocating or
    // exhausting host RAM. The retry and all other operations run normally.
    const fail=m.op==='query'&&queries.length===failQuery
    const job={...m,files:[file],version:grant.version,threads:m.threads??2,
      cache:dir,scratch:dir,memory:(fail?32:256)*1024**2,maxSpill:64*1024**2}
    const boot='import sys;sys.path.extend(sys.argv[1:]);from data_worker import main;main()'
    const output=execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
      join(root,'.private/data-1'),join(root,'.private/office-1')],
      {cwd:dir,timeout:8000,encoding:'utf8',input:JSON.stringify(job)})
    for(const line of output.trim().split('\n')){
      const frame=JSON.parse(line)
      if(frame.error){errors.push(frame.error);throw Error(frame.error)}
      if(frame.result){
        // This test launches the worker without the native supervisor.
        // Preserve the budget actually applied to each uncached attempt.
        if(m.op==='query'&&!frame.result.cached)
          frame.result.executionBudget={threads:job.threads,batch:job.batch,constrained:false,rssWatchdogBytes:job.memory*3/2}
        if(m.op==='query')corrupt?.(frame.result,queries.length)
        return frame.result
      }
      events.onmessage(frame)
    }
    return reject('no response')
  }
  const user=content=>({role:'user',content,id:'q'+c.messages.length,datasets:[grant],localOnly:true})
  const next=()=>structuredClone({...c,messages:[...c.messages,user('Count rows.')]})
  async function ask(content){
    c.messages.push(user(content))
    const evidence={}
    const result=await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,
      phase(){},delta(){},onCall:row=>calls.push(row),evidence:e=>Object.assign(evidence,e)})
    const a={...result,...evidence,role:'assistant',id:'a'+c.messages.length,state:'done',model:c.model}
    c.messages.push(a)
    return a
  }
  return {ask,next,log,queries,errors,prompts,votes,calls}
}

function recovered(answer,kind){
  const d=answer.data
  assert.ok(d,answer.content)
  assert.equal(d.complete,true)
  assert.equal(d.fallback,true)
  assert.equal(d.recovery.retries,1)
  assert.equal(d.recovery[kind],1)
  assert.ok(d.recovery.waitedMs>=900)
  assert.ok(!answer.soulOutcomes?.some(e=>e.tool==='data'&&e.status==='verified'))
}

test('worker pressure retries only the failed query and requires two fresh checks before increasing resources',local,async t=>{
  const {ask,next,log,queries,errors,votes}=session(t,{failQuery:2})
  const a=await ask(checks)
  assert.deepEqual(errors,['data_memory'])
  recovered(a,'worker')
  assert.deepEqual(log,['inspect','query','query','probe','probe','list','query','query','list'])
  assert.equal(new Set(queries.map(q=>q.id)).size,4)
  assert.deepEqual(queries[1].plan,queries[2].plan)
  assert.deepEqual(queries.map(q=>[q.threads,q.batch]),[[2,32768],[2,32768],[1,8192],[1,8192]])
  assert.deepEqual(a.data.investigation.steps.map(s=>s.rows),[[['4']],[['210']],[['2']]])
  assert.equal(a.data.verification.operations,3)
  assert.equal(a.data.verification.sourceTables,1)
  assert.ok(a.data.verification.identities>=2)
  for(const [i,value] of ['4','210','2'].entries())assert.ok(a.content.includes('**'+value+'** [Q'+(i+1)+']'))
  assert.deepEqual(api.toolHistory(next()),[])
  for(const n of [1,0,3]){
    const result=await ask('Count rows where seq > '+n+'.')
    assert.deepEqual(result.data?.rows,[[String(4-n)]],result.content)
  }
  assert.deepEqual(api.toolHistory(next()).map(e=>e.turn),['q2','q4','q6'])
  assert.deepEqual(queries.slice(4).map(q=>q.threads),[2,2,rust?4:2])
  if(rust){
    // The first two low-memory contacts from rest are linear. Check parity
    // with the closed-form two-drive result, independently of the policy.
    assert.ok(votes.some(([channels,v])=>JSON.stringify(channels)==='[[8,8]]'&&v===21/64))
    assert.equal(queries.at(-1).batch,65536)
  }
  const altered=next()
  altered.messages.at(-2).data.recovery=a.data.recovery
  assert.deepEqual(api.toolHistory(altered).map(e=>e.turn),['q2','q4'])
  assert.equal((await api.dataPolicy(altered,grant.version,'investigate')).threads,2)
})

test('a changed grant during the recovery wait blocks reuse and publication of earlier results',local,async t=>{
  const {ask,next,log,errors}=session(t,{failQuery:2,changed:true})
  const a=await ask(checks)
  assert.deepEqual(errors,['data_memory'])
  assert.deepEqual(log,['inspect','query','query','probe','probe','list'])
  assert.equal(a.data,undefined)
  assert.match(a.content,/source changed/i)
  assert.doesNotMatch(a.content,/\[Q1\]|\*\*4\*\*/)
  assert.deepEqual(api.toolHistory(next()),[])
})

test('a failed model call retains the first query, retries in reduced mode and charges the failed tokens',local,async t=>{
  const {ask,next,prompts,queries,calls}=session(t,{failModel:2})
  const a=await ask(question)
  recovered(a,'model')
  assert.deepEqual(prompts.map(p=>[p.purpose,!!p.dataRecovery]),
    [['data_step',false],['data_step',false],['data_step',true],['data_conclude',true]])
  assert.deepEqual(prompts[1].messages,prompts[2].messages)
  assert.deepEqual(queries.map(q=>[q.threads,q.batch]),[[2,32768],[1,8192]])
  assert.deepEqual(a.data.investigation.steps.map(s=>s.rows[0]),regional)
  assert.match(a.content,/East revenue was 33/)
  assert.match(a.content,/West revenue was 177/)
  const review=a.data.verification.review
  assert.deepEqual([review.accepted,review.rejected],[2,0])
  assert.deepEqual(review.bindings.map(b=>[b.claim,b.step,b.row,b.column]),[[1,1,1,2],[2,2,1,2]])
  assert.deepEqual(calls.map(row=>[row.status,row.inputTokens,row.outputTokens]),
    [['done',10,10],['failed',8,1],['done',10,10],['done',10,10]])
  assert.deepEqual([a.inputTokens,a.outputTokens],[38,31])
  assert.deepEqual(api.toolHistory(next()),[])
})

test('two citations cannot support attributing the other region’s revenue or cost to East',local,async t=>{
  const findings=[claim('East revenue was 177',1,2),claim('East cost was 15',1,2)]
  const {ask,next,prompts}=session(t,{findings})
  const a=await ask(question)
  assert.deepEqual(a.data?.investigation.steps.map(s=>s.rows[0]),regional,a.content)
  assert.ok(prompts.some(p=>p.purpose==='data_conclude'))
  assert.doesNotMatch(a.content,/East revenue was 177|East cost was 15/)
  assert.equal(a.data.fallback,true)
  assert.equal(a.data.recovery,undefined)
  assert.equal(a.data.verification.review.accepted,0)
  assert.ok(a.data.verification.review.rejected>=2)
  assert.deepEqual(api.toolHistory(next()),[])
})

test('a partly rejected review retains the grounded claim and excludes the entire turn from replay',local,async t=>{
  const {ask,next}=session(t,{findings:[claim('West cost was 4',1,2),claim('East cost was 4',1)]})
  const a=await ask(question)
  assert.match(a.content,/East cost was 4 \[Q1\]/)
  assert.doesNotMatch(a.content,/West cost was 4/)
  const review=a.data.verification.review
  assert.deepEqual([review.accepted,review.rejected],[1,1])
  assert.deepEqual(review.bindings.map(b=>[b.claim,b.step,b.row,b.column]),[[1,1,1,3]])
  assert.deepEqual(api.toolHistory(next()),[])
})

test('an inconsistent source size at the same version stops before another operation or review',local,async t=>{
  const {ask,queries,prompts,next}=session(t,{corrupt(d,i){if(i===2)d.counts[0].rows='5'}})
  const a=await ask(checks)
  assert.equal(a.data,undefined)
  assert.match(a.content,/source changed/i)
  assert.equal(queries.length,2)
  assert.deepEqual(prompts,[])
  assert.deepEqual(api.toolHistory(next()),[])
})

test('contradictory coverage fails verification without triggering pressure recovery',local,async t=>{
  const {ask,log,next}=session(t,{corrupt(d){d.rows[0][0]='4799'}})
  const a=await ask('Count rows.')
  assert.equal(a.data,undefined)
  assert.doesNotMatch(a.content,/4799/)
  assert.match(a.content,/consistency checks/)
  assert.ok(!log.includes('probe'))
  assert.deepEqual(api.toolHistory(next()),[])
})
