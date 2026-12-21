import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

const build=await rolldown({input:new URL('../src/chat/dataPolicy.ts',import.meta.url).pathname,
  platform:'node',plugins:[{name:'local',resolveId:id=>id==='@tauri-apps/api/core'?'\0mock':undefined,
    load:id=>id==='\0mock'?'export class Channel{}; export const invoke=()=>{throw Error("unexpected ipc")}':undefined}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {scanBudget}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('initial large Parquet scan uses four threads only for parallel reductions with the default budget',()=>{
  const grant={name:'orders.parquet',bytes:85332846,files:1}
  const plan={kind:'investigate',tables:['t0'],sql:'SELECT amount FROM t0',
    program:'def analyze(rows):\n    return {"sales":sum(r["amount"] for r in rows)}'}
  const normal={threads:2,batch:32768,passages:8}
  const input={role:'user',datasets:[grant]}
  const c={policy:'auto',messages:[input]}
  const wide=scanBudget(c,plan,normal,1)
  assert.deepEqual(wide,{...normal,threads:4})
  assert.equal(normal.threads,2)
  for(const p of [{terms:'secret'}, {program:'def analyze(rows):\n    return sorted(rows)'},
    {program:'def update(state, rows):\n    return state'}, {sql:'SELECT sum(x) FROM t0 GROUP BY z'},
    {sql:'SELECT x FROM t0 ORDER BY z'}, {tables:['t0','t1']}]){
    assert.equal(scanBudget(c,{...plan,...p},normal,1),normal)
  }
  for(const file of [{live:true},{bytes:1024},{name:'db.sqlite'},{files:2}]){
    const chat={...c,messages:[{...input,datasets:[{...grant,...file}]}]}
    assert.equal(scanBudget(chat,plan,normal,1),normal)
  }
  const narrow={...normal,threads:1}
  assert.equal(scanBudget(c,plan,narrow,1),narrow)
  assert.equal(scanBudget(c,plan,normal,2),normal)
  assert.equal(scanBudget({...c,messages:[input,{state:'stopped'},input]},plan,normal,1),normal)
})
