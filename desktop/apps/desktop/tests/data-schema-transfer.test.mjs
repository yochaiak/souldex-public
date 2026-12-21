// Opt-in integration. Supply the prebuilt desktop test binary with both
// offline_replay and local_collection_session. Only the planner is scripted.
// The grant broker, worker, verification, executor and SOUL replay are real.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,realpathSync,mkdirSync,statSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
async function engine(){
  const bundle=await rolldown({input:'transfer',platform:'node',plugins:[{name:'local-transport',
    resolveId:id=>id==='transfer'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataPolicy','soulPolicy'].map(name=>
        'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.schemaTransfer(cmd,args)'
    }}]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=schema-transfer.mjs').toString('base64'))
}

test('two verified operations share one granted schema, never a budget or answer',
  {skip:!native,timeout:30000},async t=>{
    const api=await engine()
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-schema-')))
    const corpus=join(dir,'files'),work=join(dir,'scratch')
    mkdirSync(corpus);mkdirSync(work)
    const files=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py']
    const sizes=files.map(name=>statSync(join(root,'apps/desktop/scripts',name)).size)
    const csv='Module,Bytes\n'+files.map((s,i)=>s+','+sizes[i]+'\n').join('')
    const path=join(corpus,'modules.csv')
    writeFileSync(path,csv)
    const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],
      {env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work},
        stdio:['pipe','pipe','inherit']})
    const closed=once(broker,'close')
    t.after(async()=>{
      broker.stdin.end()
      const [status]=await closed
      rmSync(dir,{recursive:true,force:true})
      delete globalThis.schemaTransfer
      assert.equal(status,0)
    })
    const frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
    async function read(){
      while(true){
        const {done,value}=await frames.next()
        assert.ok(!done,'native source session closed before returning a grant or receipt')
        const raw=value.match(/SD_RESULT=(.*)/)?.[1]
        if(raw)return JSON.parse(raw)
      }
    }
    const {owner,grant}=await read()
    const c={id:owner,model:'controlled',policy:'auto',datasets:[grant],messages:[],versions:[]}
    let calls=[],votes=[],planner=0,unavailable=false
    globalThis.schemaTransfer=async(cmd,{message:m,observation})=>{
      if(cmd==='context_state'){
        if(unavailable)throw Error('replay unavailable')
        const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
          {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:3000})
        const result=JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
        assert.ok(result.ok)
        votes.push({channels:observation.channels,vote:result.states[0]?.vote})
        return result
      }
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
      if(cmd==='infer'&&m.op==='generate'){
        assert.equal(m.purpose,'data_plan')
        planner++
        const plan={kind:'query',table:'t0',join:'',left:'',right:'',group:[],descending:false,
          sort:'',limit:0,format:'none',terms:'',filters:[],metrics:[{op:planner===1?'sum':'min',column:'Bytes',other:''}]}
        return {type:'done',text:JSON.stringify(plan),inputTokens:1,outputTokens:1}
      }
      assert.equal(cmd,'data')
      assert.equal(m.owner,owner)
      assert.deepEqual(m.sources,[grant.id])
      assert.deepEqual(m.versions,[grant.version])
      assert.ok(['list','inspect','query'].includes(m.op))
      calls.push(m)
      broker.stdin.write(JSON.stringify(m)+'\n')
      const frame=await read()
      if(frame.error)throw Error(frame.error)
      return frame.answer
    }
    const user=content=>({role:'user',content,id:crypto.randomUUID(),localOnly:true,datasets:[{...grant}]})
    async function ask(base,question,locale='en'){
      calls=[];votes=[]
      const state={...base,messages:[...base.messages,user(question)]}
      const a={id:crypto.randomUUID(),role:'assistant',state:'done',model:c.model}
      const start=performance.now()
      const answer=await api.execute(state,locale,{installed:[c.model],signal:new AbortController().signal,
        phase(){},delta(){},evidence:data=>Object.assign(a,data)})
      const ms=performance.now()-start
      Object.assign(a,answer)
      state.messages.push(a)
      return {state,a,ms,ops:calls.map(m=>m.op),query:calls.find(m=>m.op==='query')}
    }
    const aggregate=await ask(c,'How much storage do the modules occupy altogether in bytes?')
    assert.equal(aggregate.a.data?.plan.kind,'query',aggregate.a.content)
    assert.equal(aggregate.a.data.rows[0][0],String(sizes.reduce((a,b)=>a+b,0)))
    const count=await ask(aggregate.state,'Count all rows')
    assert.equal(count.a.data?.investigation?.compiled,true,count.a.content)
    assert.equal(count.a.data.rows[0][0],String(sizes.length))
    assert.equal(planner,1)
    const history=count.state
    const prompt='מקסימום Bytes'
    const pending=()=>({...history,messages:[...structuredClone(history.messages),user(prompt)]})
    const advice=state=>api.dataRecommendation(state,grant.version,state.messages.at(-2).data.plan.kind)
    const ordinary={threads:2,batch:32768,passages:8}
    const active=await ask(history,prompt,'he')
    assert.equal(active.a.data?.rows[0][0],String(Math.max(...sizes)),active.a.content)
    assert.equal(active.a.data.cached,false)
    assert.equal(active.a.data.verification.schemaReused,true)
    assert.deepEqual(active.ops,['list','query','list'])
    assert.equal(active.query.threads,2)
    assert.equal(active.query.batch,32768)
    assert.equal(active.a.objective.phase,'complete')
    assert.equal(active.a.soulOutcomes?.[0]?.status,'verified')
    assert.deepEqual(await advice(pending()),{budget:ordinary,reuseSchema:true})
    for(const change of [
      s=>s.policy='off',s=>s.policy='soul',s=>s.policy='recent',s=>s.origin='fork',s=>s.id='other',s=>s.model='other',
      s=>s.datasets=structuredClone(s.datasets),s=>s.cutoff=Date.now(),s=>s.editBoundary=2,
      s=>s.messages[2].datasets[0].version='stale',s=>s.messages[0].datasets[0].id='other',
      s=>s.messages[1].data.cached=true,s=>s.messages[1].data.limited=true,
      s=>s.messages[3].data.approximate=true,
      s=>s.messages[3].data.fallback=true,s=>s.messages[3].data.recovery={retries:1},
      s=>s.messages[3].state='stopped',s=>s.messages[3].objective.phase='partial',
      s=>s.messages[3].data.investigation.compiled=false,s=>s.messages[1].data.plan.table='t1',
      s=>s.messages[3].data.investigation.steps[0].preview=true,s=>s.messages[1].soulOutcomes=[],
      s=>s.messages[1].soulOutcomes.push({...s.messages[1].soulOutcomes[0]}),
      s=>s.messages[1].soulOutcomes[0].status='failed',s=>s.messages[3].soulOutcomes[0].at=1,s=>s.messages[2].id=s.messages[0].id
    ]){
      const state=pending()
      change(state)
      assert.equal((await advice(state)).reuseSchema,false,String(change))
    }
    const pressure=pending()
    pressure.messages[3].data.peakBytes=1024**3
    assert.deepEqual(await advice(pressure),{budget:{...ordinary,threads:1,batch:8192},reuseSchema:true})
    const intermediate=pending()
    intermediate.messages[1].data.peakBytes=257*1024*1024
    assert.deepEqual(await advice(intermediate),{budget:ordinary,reuseSchema:true})
    // Exercise the actual broker with a controlled high-memory receipt,
    // without increasing memory pressure on this host.
    const reduced=await ask({...history,messages:pressure.messages.slice(0,-1)},'Count rows where Bytes > 1')
    assert.equal(reduced.a.data.rows[0][0],String(sizes.length))
    assert.equal(reduced.a.data.cached,false)
    assert.equal(reduced.a.data.verification.schemaReused,true)
    assert.deepEqual(reduced.ops,['list','query','list'])
    assert.equal(reduced.query.threads,1)
    assert.equal(reduced.query.batch,8192)
    unavailable=true
    assert.equal((await advice(pending())).reuseSchema,true)
    unavailable=false
    const control=await ask({...history,policy:'off'},prompt,'he')
    assert.deepEqual(control.ops,['inspect','query','list'])
    assert.equal(control.a.content,active.a.content)
    assert.deepEqual(control.a.data.rows,active.a.data.rows)
    assert.ok(control.a.data.cached)
    const cached=await ask(history,prompt,'he')
    assert.equal(cached.a.content,control.a.content)
    assert.deepEqual(cached.ops,['list','query','list'])
    assert.equal(cached.a.soulOutcomes?.length??0,0)
    assert.equal((await advice({...cached.state,messages:[...cached.state.messages,user(prompt)]})).reuseSchema,false)
    t.diagnostic('same warm result in ms, fresh inspection '+control.ms.toFixed(1)+', verified schema '+cached.ms.toFixed(1))
    // Confirm the reverse transition with fresh work. A controlled older
    // peak tests the replay gate without inducing actual memory pressure.
    const smallest=await ask(active.state,'How much space does the smallest module use?')
    assert.equal(smallest.a.data?.plan.kind,'query',smallest.a.content)
    assert.equal(smallest.a.data.rows[0][0],String(Math.min(...sizes)))
    assert.equal(planner,2)
    const older={...smallest.state,messages:[...structuredClone(smallest.state.messages.slice(2)),user(prompt)]}
    assert.deepEqual(await advice(older),{budget:ordinary,reuseSchema:true})
    older.messages[1].data.peakBytes=1024**3
    assert.deepEqual(await advice(older),{budget:ordinary,reuseSchema:true})
    // A new exact check and one repeated check give two verified turns.
    // Only the new operation contributed to this request's worker peak.
    const anchor=await ask(c,'Minimum Bytes')
    const mixed=await ask(anchor.state,'Run separate checks:\n1. Minimum Bytes\n2. Count rows where Bytes > 0')
    const steps=mixed.a.data?.investigation?.steps
    assert.deepEqual(steps?.map(s=>s.cached),[true,false],mixed.a.content)
    assert.equal(steps[0].rows[0][0],String(Math.min(...sizes)))
    assert.equal(steps[1].rows[0][0],String(sizes.length))
    assert.equal(mixed.a.soulOutcomes?.[0]?.status,'verified')
    const next='סכום Bytes'
    const repeated=()=>({...mixed.state,messages:[...structuredClone(mixed.state.messages),user(next)]})
    assert.equal(api.toolHistory(repeated()).length,1)
    assert.deepEqual(await advice(repeated()),{budget:ordinary,reuseSchema:true})
    const opposing=repeated()
    opposing.messages.unshift(...structuredClone(aggregate.state.messages))
    opposing.messages[1].data.peakBytes=1024**3
    assert.deepEqual(await advice(opposing),{budget:ordinary,reuseSchema:true})
    const third=await ask(mixed.state,next,'he')
    assert.equal(third.a.data.cached,false)
    assert.equal(third.a.inputTokens+third.a.outputTokens,0)
    assert.deepEqual(third.ops,['list','query','list'])
    assert.equal(third.query.threads,2)
    assert.equal(third.query.batch,32768)
    assert.equal(third.a.data.verification.schemaReused,true)
    assert.equal(third.a.data.rows[0][0],String(sizes.reduce((a,b)=>a+b,0)))
    const safe=await ask({...mixed.state,policy:'off'},next,'he')
    assert.deepEqual(safe.ops,['inspect','query','list'])
    assert.equal(safe.a.content,third.a.content)
    assert.deepEqual(safe.a.data.rows,third.a.data.rows)
    for(const change of [
      s=>s.origin='fork',s=>s.policy='off',s=>s.editBoundary=2,s=>s.cutoff=Date.now(),
      s=>s.datasets=structuredClone(c.datasets),s=>s.messages[3].soulOutcomes[0].at=1,
      s=>s.messages[3].soulOutcomes.push({...s.messages[3].soulOutcomes[0]}),
      s=>s.messages[3].data.cached=true,
      s=>s.messages[1].data.investigation.compiled=false,s=>s.messages[3].data.investigation.compiled=false,
      s=>s.messages[3].data.investigation.steps[1].cached=true,s=>s.messages[3].data.investigation.steps[0].rows=[['99']],
      s=>s.messages[3].data.investigation.steps[0].sql+=' /*changed*/',
      s=>s.messages[3].data.investigation.steps[1].counts[0].rows='999',
      s=>s.messages[3].data.investigation.steps[1].preview=true,s=>s.messages[3].data.recovery={retries:1},
      s=>s.messages[3].data.verification.identities=0,s=>s.messages[3].data.verification.operations=1,
      s=>s.messages[3].data.investigation.steps[0].total='2',s=>s.messages[3].data.investigation.steps[0].columns=[],
      s=>s.messages[3].soulOutcomes=[],
      s=>s.messages[3].soulOutcomes[0].status='failed',s=>s.messages[1].soulOutcomes=[],
      s=>s.messages[3].objective.phase='partial',s=>s.messages[3].state='stopped',s=>s.messages[3].data.fallback=true,
      s=>s.messages[2].datasets[0].id='other',s=>s.messages[2].id=s.messages[0].id
    ]){
      const state=repeated()
      change(state)
      assert.deepEqual(await advice(state),{budget:ordinary,reuseSchema:false},String(change))
    }
    unavailable=true
    assert.deepEqual(await advice(repeated()),{budget:ordinary,reuseSchema:true})
    unavailable=false
    const mixedPressure=repeated()
    mixedPressure.messages[1].data.peakBytes=257*1024*1024
    mixedPressure.messages[3].data.peakBytes=1024**3
    assert.deepEqual(await advice(mixedPressure),{budget:ordinary,reuseSchema:true})
    writeFileSync(path,csv+'changed.py,5\n')
    const invalidated=await ask(mixed.state,next,'he')
    assert.deepEqual(invalidated.ops,['list'])
    assert.equal(invalidated.a.data,undefined)
    assert.equal(invalidated.a.objective.phase,'partial')
    const changed=await ask(history,prompt,'he')
    assert.deepEqual(changed.ops,['list'])
    assert.equal(changed.a.data,undefined)
    assert.equal(changed.a.objective.phase,'partial')
  })

test('a local chat calculation survives native journal updates and rechecks a changed file',
  {skip:!native,timeout:30000},async t=>{
    const api=await engine()
    const broker=spawn(native,['--ignored','--exact','studio::watch::recheck::chat_session','--nocapture','--test-threads=1'],
      {env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_WATCH_CHAT:'1'},stdio:['pipe','pipe','inherit']})
    const closed=once(broker,'close')
    t.after(async()=>{
      broker.stdin.end()
      const [status]=await closed
      delete globalThis.schemaTransfer
      assert.equal(status,0)
    })
    const frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
    async function read(){
      while(true){
        const {done,value}=await frames.next()
        assert.ok(!done,'native session closed')
        const raw=value.match(/WATCH_RESULT=(.*)/)?.[1]
        if(raw)return JSON.parse(raw)
      }
    }
    const {owner,grant}=await read()
    const c={id:owner,model:'local',title:'Report',policy:'off',datasets:[grant],versions:[],messages:[
      {id:'1'.repeat(32),role:'user',content:'Sum and average of Total where Area = "West"',localOnly:true,datasets:[grant]}]}
    globalThis.schemaTransfer=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
      assert.equal(cmd,'data')
      broker.stdin.write(JSON.stringify(m)+'\n')
      const frame=await read()
      if(frame.error)throw Error(frame.error)
      return frame.answer
    }
    const answer=await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,
      phase(){},delta(){},evidence(){}})
    assert.deepEqual(answer.data?.recheck?.metrics.map(m=>m.op),['sum','avg'],answer.content)
    assert.equal(answer.data.recheck.filters[0].value,'West')
    c.messages.push({...answer,id:'2'.repeat(32),role:'assistant',state:'done',model:c.model})
    broker.stdin.write(JSON.stringify({op:'save',id:owner,rev:0,chat:c})+'\n')
    const result=await read()
    assert.equal(result.jobs[0].state,'ready')
    assert.equal(result.changes,1)
    assert.deepEqual(result.jobs[0].history.map(h=>h.calculation.matched),['4','3'])
    assert.deepEqual(result.jobs[0].history.map(h=>h.calculation.results[1].present),['3','2'])
    assert.deepEqual(result.jobs[0].history.map(h=>h.calculation.results[0].value),['10.000000000000','9.000000000000'])
  })
