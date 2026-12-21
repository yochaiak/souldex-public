// Run the optional live calculation/replay check with SOULDEX_DATA_TEST_BINARY
// set to the desktop Rust *test harness* containing soul::tests::offline_replay.
// Calculation requests use only synthetic files in a fresh temporary directory.
import {test} from 'node:test'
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
const live=rust&&existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
const bundle=await rolldown({input:'endurance',platform:'node',plugins:[{
  name:'transport',
  resolveId(name){if(name==='endurance'||name==='@tauri-apps/api/core')return '\0'+name},
  load(id){
    if(id==='\0endurance')return ['dataPolicy','dataInvestigation','dataHistory','soulPolicy','dataVerification'].map(name=>
      'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat/'+name+'.ts'))).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(cmd,q)=>globalThis.enduranceIPC(cmd,q)'
  }
}]})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const api=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=endurance.mjs').toString('base64'))
const {investigate,dataPolicy,toolOutcome,toolHistory,evidenceWindow,InvestigationHistory}=api

const grant={id:'d'.repeat(32),version:'a'.repeat(64),name:'events.csv',bytes:1000,files:1}
const table={id:'t0',kind:'table',name:grant.name,warnings:[],columns:['seq','units'].map(name=>({name,type:'INTEGER'}))}
const catalog={version:grant.version,tables:[table],total:1,skipped:0}
const user=i=>({role:'user',id:'q'+i,content:'Check the requested cumulative totals.',datasets:[grant]})
function conversation(){
  return {id:'b'.repeat(32),model:'controlled',policy:'auto',versions:[],datasets:[grant],messages:[user(0)]}
}
function decision(i,sql='SELECT sum(units) AS total FROM t0 WHERE seq <= '+i){
  return {title:'Cumulative total '+i,sql,terms:'',program:'',action:'finish'}
}
const series=(start,n)=>Array.from({length:n},(_,i)=>decision(start+i))
const expected=i=>String(i*(i+1)/2)
const counts=[{id:'t0',rows:'100'}]
function result(m,i,extra={}){
  return {plan:m.plan,sql:m.plan.sql,version:grant.version,counts,columns:['total'],rows:[[expected(i)]],
    elapsedMs:9,peakBytes:64*1024**2,cached:false,complete:true,limited:false,approximate:false,
    warnings:[],sources:[grant.name],citations:[],matched:'1',total:'1',...extra}
}
function run(c,compiled,options={}){
  const review={signal:options.signal??new AbortController().signal,phase(){},ui:en=>en,hasModel:true,
    call:options.call??(()=>assert.fail('A precompiled check must not invoke the planner'))}
  return investigate(c,'en',review,{catalog,schema:'t0(seq, units)',ask:c.messages.at(-1).content,
    context:'',refs:[grant],format:'none',compiled,resume:options.resume})
}

test('a measured step cannot fill a gap in the resource history of a different step',()=>{
  for(const missing of [1,2,3]){
    const history=new InvestigationHistory()
    for(let i=1;i<=3;i++){
      const executionBudget=i===missing?undefined:{threads:2,batch:32768,constrained:false,rssWatchdogBytes:3*1024**3}
      history.append('check',result({plan:decision(i)},i,{executionBudget}))
    }
    assert.equal(history.executionBudget,undefined)
  }
  for(const peakBytes of [0,-1,1.5]){
    const history=new InvestigationHistory(),executionBudget={threads:2,batch:32768,constrained:false,rssWatchdogBytes:3*1024**3}
    history.append('check',result({plan:decision(1)},1,{executionBudget,peakBytes}))
    history.append('check',result({plan:decision(2)},2,{executionBudget}))
    assert.equal(history.executionBudget,undefined)
  }
})

test('investigation resource history conservatively combines fresh watchdogs and peaks',()=>{
  const MiB=1024**2
  const history=new InvestigationHistory(),applied={threads:2,batch:32768,constrained:false}
  const add=(peak,watchdog,extra={},cached=false)=>history.append('check',result({plan:decision(history.steps.length+1)},1,{
    peakBytes:peak*MiB,cached,executionBudget:{...applied,rssWatchdogBytes:watchdog,...extra}
  }))
  add(250,3*1024**3)
  add(64,384*MiB,{threads:1,batch:8192,constrained:true})
  add(900,384*MiB,{},true)
  assert.equal(history.peakBytes,250*MiB)
  assert.deepEqual(history.executionBudget,{threads:1,batch:8192,constrained:true,rssWatchdogBytes:384*MiB})
  assert.equal(api.dataMemoryPulse(history),undefined)
  add(260,3*1024**3)
  assert.equal(api.dataMemoryPulse(history),-8)
  add(64,undefined)
  add(64,3*1024**3)
  assert.deepEqual(history.executionBudget,{threads:1,batch:8192,constrained:true})
})

test('long histories keep named and endpoint evidence within the planning byte budget',()=>{
  const steps=series(1,180).map((op,i)=>({...result({plan:op},i+1),title:op.title+' שורה'}))
  const selected=evidenceWindow(steps,'Compare [Q63] and [Q119] with the baseline and final result.',4200)
  assert.ok(Buffer.byteLength(JSON.stringify(selected))<=4200)
  assert.equal(new Set(selected.map(s=>s.step)).size,selected.length)
  for(const id of [1,63,119,180]){
    const row=selected.find(s=>s.step===id)
    assert.deepEqual(row?.rows,[[expected(id)]],'Q'+id)
    assert.deepEqual(row.columns,['total'])
  }
})

test('a long stream of wide receipts retains whole rows, final values and bounded citation IDs',()=>{
  const history=new InvestigationHistory()
  for(let i=1;i<=64;i++){
    const plan=decision(i)
    const rows=Array.from({length:100},(_,j)=>[String(i*100+j),String(i).padEnd(800,'x')])
    const citations=Array.from({length:12},(_,j)=>({id:'t1',name:'memo.txt',
      location:'line '+(12*i+j),text:('evidence '+i+' '+j).padEnd(350,'a')}))
    history.append(plan.title,result({plan},i,{total:'100',matched:'100',columns:['key','label'],rows,citations}))
  }
  const citations=history.citations()
  assert.equal(history.steps.length,64)
  assert.equal(history.limited,true)
  assert.equal(history.complete,true)
  assert.equal(history.steps.at(-1).rows.length,100)
  assert.ok(history.steps[0].preview)
  assert.ok(citations.length<=48&&citations.length>0)
  assert.ok(Buffer.byteLength(JSON.stringify(history.steps))<=900*1024)
  for(const [i,s] of history.steps.entries()){
    assert.deepEqual(s.counts,counts)
    assert.equal(s.total,'100')
    for(const [j,row] of s.rows.entries())
      assert.deepEqual(row,[String((i+1)*100+j),String(i+1).padEnd(800,'x')])
    for(const ref of s.passageIds??[])assert.ok(citations[ref-1].text.startsWith('evidence '+(i+1)+' '))
  }
})

test('interrupted planning resumes strictly after verified operations without renumbering or crossing revisions',async t=>{
  const c=conversation(),executed=[]
  c.messages[0].content='Independently calculate each total.\n'+series(1,45).map((_,i)=>
    (i+1)+'. Sum units through threshold '+(i+1)).join('\n')
  t.after(()=>delete globalThis.enduranceIPC)
  globalThis.enduranceIPC=async(cmd,{message:m})=>{
    assert.equal(cmd,'data')
    const n=Number(m.plan.sql.match(/<= (\d+)$/)[1])
    executed.push(n)
    return result(m,n)
  }
  const call=async(purpose,messages)=>{
    assert.equal(purpose,'data_step')
    const n=Number(messages.at(-1).content.match(/threshold (\d+)$/)[1])
    if(n===36&&executed.length===35&&!stalled){stalled=true;throw Error('data_model_stalled')}
    if(n===41&&executed.length===40&&!pressure){pressure=true;throw Error('data_model_pressure')}
    return JSON.stringify(decision(n))
  }
  let stalled=false,pressure=false
  const first=await run(c,undefined,{call})
  assert.equal(first.complete,false)
  assert.equal(first.investigation.steps.length,35)
  assert.equal(first.investigation.remaining,10)
  assert.match(first.investigation.stop,/stopped/i)
  await assert.rejects(run(c,undefined,{call,resume:{...first,version:'old'}}),/data_changed/)
  const second=await run(c,undefined,{call,resume:first})
  assert.equal(second.complete,false)
  assert.equal(second.investigation.offset,35)
  assert.equal(second.investigation.remaining,5)
  assert.match(second.investigation.stop,/memory/i)
  const last=await run(c,undefined,{call,resume:second})
  assert.equal(last.complete,true)
  assert.equal(last.investigation.offset,40)
  assert.equal(last.investigation.steps.length,5)
  const visible=evidenceWindow(last.investigation.steps,'Show Q43',4200,undefined,false,40)
  assert.deepEqual(visible.find(s=>s.step===43).rows,[[expected(43)]])
  assert.deepEqual(executed,Array.from({length:45},(_,i)=>i+1))
})

test('historical peaks cannot throttle the current run, a new high peak does, and a late abort stops its own job',async t=>{
  const c=conversation(),controller=new AbortController(),queries=[],stops=[]
  t.after(()=>delete globalThis.enduranceIPC)
  globalThis.enduranceIPC=async(cmd,{message:m,events})=>{
    assert.equal(cmd,'data')
    assert.equal(m.owner,c.id)
    if(m.op==='stop'){stops.push(m.id);return}
    assert.equal(m.op,'query')
    const index=queries.push(m)
    if(index===38){
      controller.abort()
      events.onmessage({phase:'query',current:999,total:999})
    }
    const peak=index===1||index===35?256*1024**2:64*1024**2
    return result(m,index,{cached:index===1,peakBytes:peak,
      executionBudget:{threads:m.threads,batch:m.batch,constrained:false,rssWatchdogBytes:384*1024**2}})
  }
  await assert.rejects(run(c,series(1,45),{signal:controller.signal}),{name:'AbortError'})
  assert.equal(queries.length,38)
  assert.equal(new Set(queries.map(m=>m.id)).size,38)
  assert.deepEqual(stops,[queries.at(-1).id])
  assert.equal(queries[1].threads,queries[0].threads)
  assert.equal(queries[34].threads,queries[0].threads)
  for(const q of queries.slice(35))assert.deepEqual([q.threads,q.batch],[1,8192])
  assert.equal(toolHistory(c).length,0)
})

test('cosmetic changes that return no new evidence stop an open investigation',async t=>{
  const c=conversation()
  let planned=0,executed=0
  t.after(()=>delete globalThis.enduranceIPC)
  globalThis.enduranceIPC=async(cmd,{message:m})=>{
    assert.equal(cmd,'data')
    executed++
    return result(m,100,{columns:['amount_'+executed]})
  }
  const data=await run(c,undefined,{call:async purpose=>{
    assert.equal(purpose,'data_step')
    assert.ok(++planned<8,'A stalled planner must be bounded')
    return JSON.stringify({...decision(planned,'SELECT sum(units) AS amount_'+planned+' FROM t0'),action:'explore'})
  }})
  assert.equal(executed,4)
  assert.equal(data.complete,false)
  assert.ok(data.investigation.stop)
})

test('two long investigations over the real worker yield two Rust replay pulses, never one per step',
  {skip:!live,timeout:60000},async t=>{
    if(process.platform==='darwin'&&execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],
      {encoding:'utf8'}).trim()!=='1')return t.skip('Host under memory pressure')
    assert.ok(readFileSync(rust).includes('SOUL_RESULT='),'Expected the desktop Rust test harness')
    const dir=mkdtempSync(join(tmpdir(),'souldex-endurance-'))
    t.after(()=>{delete globalThis.enduranceIPC;rmSync(dir,{recursive:true,force:true})})
    const csv='seq,units\n'+Array.from({length:100},(_,i)=>[i+1,i+1].join(',')).join('\n')+'\n'
    const file={...grant,path:join(dir,grant.name),bytes:Buffer.byteLength(csv)}
    writeFileSync(file.path,csv)
    const c=conversation(),votes=[],requests=[]
    let verifier
    globalThis.enduranceIPC=async(cmd,{message:m,observation})=>{
      if(cmd==='context_state'){
        const text=execFileSync(rust,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
          {encoding:'utf8',input:JSON.stringify({op:'context',observation})+'\n',timeout:5000})
        const answer=JSON.parse(text.match(/SOUL_RESULT=(.*)/)[1])
        votes.push([observation.channels,answer.states[0].vote])
        return answer
      }
      assert.equal(cmd,'data')
      assert.equal(m.op,'query')
      assert.equal(m.owner,c.id)
      assert.deepEqual(m.sources,[grant.id])
      assert.deepEqual(m.versions,[grant.version])
      requests.push(m.id)
      const job={...m,files:[file],version:grant.version,memory:256*1024**2,maxSpill:64*1024**2,cache:dir,scratch:dir}
      const boot='import sys;sys.path.extend(sys.argv[1:]);from data_worker import main;main()'
      const text=execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
        join(root,'.private/data-1'),join(root,'.private/office-1')],
        {cwd:dir,timeout:5000,encoding:'utf8',input:JSON.stringify(job)})
      const frames=text.trim().split('\n').map(line=>JSON.parse(line))
      assert.ok(frames.slice(0,-1).every(frame=>frame.phase))
      if(frames.at(-1).error)throw Error(frames.at(-1).error)
      const result=frames.at(-1).result
      if(!result.cached)result.executionBudget={threads:job.threads,batch:job.batch,constrained:false,rssWatchdogBytes:job.memory*3/2}
      verifier.verify(result,m.plan)
      return result
    }
    const count=36
    for(let i=0;i<2;i++){
      const request=c.messages.at(-1).id
      verifier=new api.DataVerifier(grant.version,false)
      const data=await run(c,series(1+i*count,count))
      data.verification=verifier.summary()
      assert.equal(data.verification.operations,count)
      assert.equal(data.complete,true)
      assert.equal(data.cached,false)
      assert.equal(data.investigation.steps.length,count)
      assert.ok(data.peakBytes<=96*1024**2)
      for(const [index,step] of data.investigation.steps.entries()){
        assert.deepEqual(step.rows,[[expected(1+i*count+index)]])
        assert.deepEqual(step.counts,counts)
        assert.equal(step.cached,false)
      }
      const objective={owner:c.id,request,strategy:'standard',steps:['data'],completed:['data'],failed:[],phase:'complete'}
      c.messages.push({role:'assistant',id:'a'+i,model:c.model,state:'done',objective,data,
        soulOutcomes:[toolOutcome(c,'data','verified')]},user(i+1))
    }
    const next=chat=>dataPolicy(chat,grant.version,'investigate')
    assert.equal(requests.length,2*count)
    assert.equal(new Set(requests).size,requests.length)
    assert.equal(toolHistory(c).length,2)
    assert.equal((await next(c)).threads,4)
    assert.deepEqual(votes,[[[[8,8]],21/64]])
    // For two unit drives from rest both contacts remain linear. An ordinary
    // recurrence should reproduce this particular scheduling decision.
    let first=0,second=0
    for(const pulse of votes[0][0][0]){
      const drive=pulse/8
      second=second/4+(3*drive+9*first)/16
      first=(first+3*drive)/4
    }
    assert.equal(votes[0][1],second/2)
    for(const invalidate of [
      d=>d.investigation.steps[32].cached=true,
      d=>d.investigation.steps[33].approximate=true,
      d=>d.investigation.steps[34].counts=[],
      d=>d.investigation.steps[35].sql=d.investigation.steps[0].sql,
      d=>d.investigation.stop='Interrupted',
      d=>d.investigation.offset=1,
      d=>d.investigation.remaining=1
    ]){
      const copy=structuredClone(c)
      invalidate(copy.messages[3].data)
      assert.equal((await next(copy)).threads,2)
    }
    assert.equal(votes.length,1)
    t.diagnostic('Worker requests '+requests.length+', replay vote '+votes[0][1]+', peak bytes '+
      [c.messages[1].data.peakBytes,c.messages[3].data.peakBytes].join(', '))
  })
