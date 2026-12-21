import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {rolldown} from 'rolldown'

let DataRecovery,DataVerifier
const grant={id:'c'.repeat(32),version:'1'.repeat(64),files:1,name:'Events.parquet',bytes:101*2**30}
const owner='d'.repeat(32)
before(async()=>{
  const base=fileURLToPath(new URL('../src/chat/',import.meta.url))
  const bundle=await rolldown({input:'recovery',platform:'node',plugins:[{
    name:'native-boundary',
    resolveId:id=>id==='recovery'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?['dataRecovery','dataVerification'].map(n=>'export * from '+JSON.stringify(join(base,n+'.ts'))).join('\n'):
      id==='\0ipc'?'export class Channel{};export const invoke=(cmd,{message})=>globalThis.recoveryCommand(cmd,message)':undefined
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  ;({DataRecovery,DataVerifier}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=recovery.mjs').toString('base64')))
})
after(()=>{delete globalThis.recoveryCommand})

function scenario(levels,live=false,action){
  let tick=0
  const phases=[],messages=[],waits=[],reads=[]
  const controller=new AbortController(),{signal}=controller
  const refs=[{...grant,live}]
  const clock={now:()=>tick,pressure:async()=>{
    const value=levels.length>1?levels.shift():levels[0]
    reads.push(value)
    return value
  },sleep:async(ms,s)=>{s.throwIfAborted();tick+=ms;waits.push(ms)}}
  const recovery=new DataRecovery(owner,refs,signal,p=>phases.push(p),'en',clock)
  globalThis.recoveryCommand=(cmd,m)=>{
    assert.equal(cmd,'data')
    assert.equal(m.owner,owner)
    messages.push(m)
    if(m.op==='list')return refs
    return action?.(m)
  }
  const query=(op='query')=>recovery.job(owner,{op,threads:4,batch:65536,sources:[grant.id],versions:[grant.version]},signal,()=>{})
  return {waits,reads,recovery,controller,phases,messages,query,clock}
}

test('a single critical spike resets the stable window before resuming inference',async()=>{
  const {waits,recovery,reads,messages}=scenario(['critical','normal','warning','critical','normal','normal'])
  const prompt=[{role:'user',content:'count items'}],attempts=[]
  const call=recovery.model(async(p,q,reduced)=>{
    assert.equal(p,'data_step')
    assert.equal(q,prompt)
    attempts.push(reduced)
    if(!reduced)throw Error('data_model_pressure')
    return 'ok'
  })
  assert.equal(await call('data_step',prompt),'ok')
  assert.deepEqual(attempts,[false,true])
  assert.deepEqual(reads,['critical','normal','warning','critical','normal','normal'])
  assert.deepEqual(waits,[1000,2000,4000,4000,4000])
  assert.deepEqual(messages.map(m=>m.op),['list'])
  const result={}
  recovery.record(result)
  assert.deepEqual(result,{fallback:true,recovery:{model:1,worker:0,retries:1,waitedMs:15000}})
})
test('persistent pressure expires without ever relaunching the worker',async()=>{
  const {query,waits,messages}=scenario(['critical'],false,()=>{throw Error('data_memory')})
  await assert.rejects(query(),/data_memory/)
  assert.equal(waits.reduce((a,b)=>a+b),60000)
  assert.deepEqual(messages.map(m=>m.op),['query'])
})
test('bounded attempts, source checks and reduced worker hints also apply to inspection',async()=>{
  let fails=0
  const {query,messages}=scenario(['warning'],false,()=>{if(++fails<3)throw 'data_memory';return 'ready'})
  assert.equal(await query('inspect'),'ready')
  assert.equal(await query(),'ready')
  assert.deepEqual(messages.map(m=>m.op),['inspect','list','inspect','list','inspect','query'])
  assert.deepEqual(messages.filter(m=>m.op!=='list').map(m=>[m.threads,m.batch]),[[4,65536],[1,8192],[1,8192],[1,8192]])
  assert.equal(new Set(messages.map(m=>m.id)).size,messages.length)
  const failed=scenario(['normal'],false,()=>{throw Error('data_memory')})
  await assert.rejects(failed.query(),/data_memory/)
  assert.equal(failed.messages.filter(m=>m.op==='query').length,3)
})
test('global retry allowance ends across otherwise successful operations',async()=>{
  let i=0
  const {query,messages}=scenario(['normal'],false,()=>{if(++i%2)throw Error('data_memory');return 'done'})
  for(let j=0;j<4;j++)assert.equal(await query(),'done')
  await assert.rejects(query(),/data_memory/)
  assert.equal(messages.filter(m=>m.op==='list').length,4)
})
test('cancellation interrupts an unresponsive probe or a pending wait',async()=>{
  for(const probe of [true,false]){
    const {query,messages,clock,controller}=scenario(['critical'],false,()=>{throw Error('data_memory')})
    if(probe)clock.pressure=()=>new Promise(()=>{})
    else clock.sleep=(_,s)=>new Promise((_,reject)=>s.addEventListener('abort',()=>reject(s.reason)))
    const pending=query()
    setTimeout(()=>controller.abort(),15)
    await assert.rejects(pending,{name:'AbortError'})
    assert.deepEqual(messages.map(m=>m.op),['query'])
  }
})
test('live snapshots, unknown pressure and unrelated errors are never silently replayed',async()=>{
  for(const [live,level,error] of [[true,'normal','data_memory'],[false,'unknown','data_memory'],[false,'normal','data_disk'],[false,'normal','data_changed']]){
    const {query,messages,waits}=scenario([level],live,()=>{throw Error(error)})
    await assert.rejects(query(),new RegExp(error))
    assert.deepEqual(messages.map(m=>m.op),['query'])
    assert.equal(waits.length,0)
  }
})

const plan={kind:'query',table:'t0',filters:[{column:'region',op:'=',value:'East'}],group:['branch'],
  metrics:[{op:'count',column:'*'},{op:'count',column:'cost'},{op:'missing',column:'cost'},{op:'distinct',column:'cost'}]}
const sample={version:grant.version,plan,matched:'9007199254740994',total:'9007199254740995',
  columns:['branch','count','count(cost)','missing(cost)','distinct(cost)'],
  rows:[['a','9007199254740993','9007199254740991','2','111'],['b','1','0','1','0']],
  complete:true,limited:false,approximate:false,citations:[],warnings:[]}
test('receipt verification checks group totals, distinct counts and filter identity with exact integers',()=>{
  const checker=new DataVerifier(grant.version,false)
  checker.verify(sample,plan)
  assert.ok(checker.summary().identities>=4)
  for(const mutate of [
    d=>d.rows[1][1]='0',d=>d.rows[1][3]='0',d=>d.rows[0][1]='9007199254740992',
    d=>d.rows[0][4]='9007199254740992',d=>d.plan.filters[0].value='West',
    d=>d.rows[0].pop(),d=>d.rows[1][1]=1,d=>d.total='0',d=>d.matched='1e9'
  ]){
    const invalid=structuredClone(sample)
    mutate(invalid)
    assert.throws(()=>checker.verify(invalid,plan),/data_(verification|coverage)/)
  }
  checker.verify({...sample,rows:sample.rows.slice(0,1),limited:true},plan)
  assert.throws(()=>checker.verify({...sample,rows:sample.rows.slice(0,1)},plan),/data_(verification|coverage)/)
})
test('source table sizes must stay fixed across operations and resumed segments',()=>{
  const check=new DataVerifier(grant.version,false)
  const sql={kind:'investigate',tables:['t0'],sql:'SELECT n FROM t0',program:'def analyze(rows): return rows'}
  const base={...sample,plan:sql,counts:[{id:'t0',rows:'1000000'}],programMode:'stream',batches:1000,inputRows:'1000000',matched:'2',total:'2'}
  check.resume([{version:grant.version,investigation:{steps:[base]}}])
  check.verify(base,sql)
  assert.throws(()=>check.verify({...base,counts:[{id:'t0',rows:'999999'}]},sql),/data_changed/)
  for(const invalid of [{batches:1},{inputRows:'100'},{counts:[]},{matched:'1'},{total:'3'},{counts:[...base.counts,...base.counts]}])
    assert.throws(()=>check.verify({...base,...invalid},sql),/data_verification/)
})
