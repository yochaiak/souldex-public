// Optional offline integration with a prebuilt desktop Rust test executable.
// SOULDEX_DATA_TEST_BINARY must point to the test harness with offline_replay.
// The planner and IPC transport are controlled here. Queries, receipt filtering,
// native SOUL replay, cancellation messages and the cache are production code.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
async function engine(){
  const bundle=await rolldown({input:join(root,'apps/desktop/src/chat/agent.ts'),platform:'node',plugins:[{
    name:'ipc',
    resolveId(id){if(id==='@tauri-apps/api/core')return '\0'+id},
    load(id){
      if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=globalThis.testDataInvoke'
    }
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=data-policy-integration.mjs').toString('base64'))
}

test('real local data receipts influence the next query and withdraw after cache hits or cancellation',
  {skip:!native,timeout:30000},async t=>{
    assert.ok(readFileSync(native).includes('SOUL_RESULT='),'Expected a desktop Rust test harness')
    const dir=mkdtempSync(join(tmpdir(),'souldex-queries-'))
    t.after(()=>{delete globalThis.testDataInvoke;delete globalThis.isTauri;rmSync(dir,{recursive:true,force:true})})
    const path=join(dir,'amounts.csv')
    const csv='ID,Amount\n'+Array.from({length:100000},(_,j)=>(j+1)+','+(j===99999?100001:j+1)).join('\n')+'\n'
    writeFileSync(path,csv)
    const source={id:'b'.repeat(32),name:'amounts.csv',files:1,bytes:csv.length,version:'1'.repeat(64)}
    const c={id:'a'.repeat(32),model:'fixture',policy:'auto',datasets:[source],versions:[],messages:[]}
    let turn,live
    const requests=[],votes=[],stopped=[],reads=[]
    globalThis.isTauri=true
    globalThis.testDataInvoke=async(command,{message:m,observation,events})=>{
      if(command==='context_state'){
        const text=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
          input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:3000})
        const result=JSON.parse(text.match(/SOUL_RESULT=(.*)/)[1])
        votes.push(result.states[0].vote)
        return result
      }
      if(command==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(command==='studio'&&m.op==='capabilities')return {platform:'fixture',version:'1',tools:{data:true,soul:true}}
      if(command==='infer'&&m.op==='models')return {models:[c.model]}
      if(command==='infer'&&m.op==='generate'){
        assert.equal(m.purpose,'data_plan')
        assert.ok(!JSON.stringify(m).includes(dir))
        return {type:'done',text:JSON.stringify(turn.plan),inputTokens:1,outputTokens:1}
      }
      assert.equal(command,'data')
      assert.equal(m.owner,c.id)
      if(m.op==='stop'){
        assert.equal(m.id,live.id)
        stopped.push(m.id)
        live.child.kill()
        return
      }
      assert.deepEqual(m.sources,[source.id])
      assert.deepEqual(m.versions,[source.version])
      if(['list','inspect'].includes(m.op))reads.push(m.op)
      if(m.op==='list')return [source]
      if(m.op==='query')requests.push(m)
      const boot="import sys,runpy;sys.path.extend(sys.argv[1:]);runpy.run_module('data_worker',run_name='__main__')"
      const child=spawn('/opt/homebrew/bin/python3.11',['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
        join(root,'.private/data-1'),join(root,'.private/office-1')],{cwd:dir,timeout:5000})
      live={id:m.id,child}
      const closed=once(child,'close')
      const job={...m,files:[{...source,path}],version:source.version,cache:dir,scratch:dir,
        maxSpill:128<<20,threads:m.threads??2,memory:turn.low&&m.op==='query'?32<<20:512<<20}
      child.stdin.end(JSON.stringify(job))
      let result,error
      for await (const line of createInterface({input:child.stdout})){
        const frame=JSON.parse(line)
        if(frame.result)result=frame.result
        else if(frame.error)error=frame.error
        else{
          events.onmessage(frame)
          if(turn.cancel&&m.op==='query')turn.controller.abort()
        }
      }
      await closed
      live=undefined
      if(error)throw Error(error)
      // This transport starts the worker directly, so report the limits
      // passed to that process just as the native broker does.
      if(m.op==='query'&&!result.cached)result.executionBudget={threads:job.threads,batch:job.batch,constrained:false,rssWatchdogBytes:job.memory*3/2}
      return result
    }
    const {execute}=await engine()
    async function ask(id,{cancel=false,low=false}={}){
      const plan={kind:'query',table:'t0',join:'',left:'',right:'',group:[],descending:false,
        sort:'',limit:0,format:'none',terms:'',filters:[{column:'ID',op:'>=',value:String(id)}],
        metrics:[{op:'sum',column:'Amount',other:''}]}
      turn={plan,cancel,low,controller:new AbortController()}
      const u={id:'q'+c.messages.length,role:'user',content:'Sum Amount for ID >= '+id,datasets:[source],localOnly:true}
      const a={id:'a'+c.messages.length,role:'assistant',model:c.model,state:'done',content:''}
      c.messages.push(u)
      try{
        const result=await execute(c,'en',{signal:turn.controller.signal,installed:[c.model],
          phase(){},delta(){},evidence:data=>Object.assign(a,data)})
        assert.equal(cancel,false)
        if(low){
          assert.equal(result.data,undefined)
          assert.deepEqual(a.objective.failed,['data'])
        }else{
          assert.equal(result.data?.rows[0][0],String(5000050001-id*(id-1)/2),result.content)
          assert.equal(result.data.matched,String(100001-id))
          assert.deepEqual(a.objective.completed,['data'])
          assert.equal(a.soulOutcomes?.[0]?.status,result.data.cached?undefined:'verified')
        }
        a.content=result.content
        a.data=result.data
      }catch(e){
        if(!cancel||e.name!=='AbortError')throw e
        a.state='stopped'
        assert.equal(a.data,undefined)
        assert.equal(a.soulOutcomes,undefined)
      }
      c.messages.push(a)
      c.messages=JSON.parse(JSON.stringify(c.messages))
      return a
    }
    const first=await ask(1)
    const second=await ask(50001)
    assert.ok(Math.max(first.data.peakBytes,second.data.peakBytes)<=192*1024*1024)
    const third=await ask(99990)
    assert.ok(!third.data.cached)
    assert.equal(third.data.verification.schemaReused,true)
    assert.deepEqual(reads,['inspect','inspect','list'])
    assert.ok(votes.includes(21/64))
    assert.deepEqual(requests.map(m=>[m.threads,m.batch]),[[2,32768],[2,32768],[4,65536]])
    const cached=await ask(99990)
    assert.ok(cached.data.cached)
    await ask(22)
    assert.equal(requests.at(-1).threads,2)
    assert.equal(reads.at(-1),'inspect')
    await ask(23)
    await ask(24,{cancel:true})
    assert.equal(requests.at(-1).threads,4)
    assert.deepEqual(stopped,[requests.at(-1).id])
    await ask(25)
    assert.equal(requests.at(-1).threads,2)
    await ask(26,{low:true})
    await ask(27)
    assert.equal(requests.at(-1).threads,2)
    // Supply a high-water measurement without exhausting the host.
    c.messages.at(-1).data.peakBytes=1024*1024*1024
    await ask(28)
    assert.deepEqual([requests.at(-1).threads,requests.at(-1).batch],[1,8192])
    assert.equal(reads.at(-1),'inspect')
    t.diagnostic('first two query peak bytes '+[first.data.peakBytes,second.data.peakBytes].join(', ')+
      ' / requested thread sequence '+requests.map(m=>m.threads).join(','))
})
