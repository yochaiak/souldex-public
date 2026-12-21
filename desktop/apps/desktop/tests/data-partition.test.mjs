// Opt in with SOULDEX_TEST_WORKER_SNAPSHOT pointing at a completed worker
// audit directory. Only metadata counters are projected. Never open PDFs,
// use the live acquisition manifest, or add the projections to its totals.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const source=process.env.SOULDEX_TEST_WORKER_SNAPSHOT

async function desktop(){
  const bundle=await rolldown({input:'partition-chat',platform:'node',plugins:[{
    name:'partition-worker',
    resolveId:id=>id==='partition-chat'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load:id=>id==='\0app'?['dataTurn','dataEvidence'].map(k=>
      'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',k+'.ts'))).join('\n'):
      id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,m)=>globalThis.partitionBridge(cmd,m)':undefined
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}

function local(dir,script,input){
  const boot='import sys;sys.path.extend(sys.argv[1:]);'+script
  return execFileSync(python,['-IBS','-c',boot,...['apps/desktop/scripts','.private/data-1',
    '.private/office-1','qa/workbench'].map(p=>join(root,p))],
    {cwd:dir,input:JSON.stringify(input),encoding:'utf8',timeout:15000})
}

function session(app,dir,files,{skipped=0,split=false}={}){
  const selections=split?[files.slice(0,-1),files.slice(-1)]:[files]
  const datasets=selections.map(group=>({
    id:randomBytes(16).toString('hex'),name:group.length===1?group[0].name:'projection',
    files:group.length,bytes:group.reduce((n,f)=>n+f.bytes,0),skipped,
    version:createHash('sha256').update(group.map(f=>f.version).join('')).digest('hex')
  }))
  const version=datasets.map(r=>r.version).join(':')
  const state={id:randomBytes(16).toString('hex'),datasets,messages:[],policy:'auto'}
  const requests=[],phases=[]
  // Replace only the Tauri transport. Use the same worker bootstrap, request
  // fields, progress frames, result verification and conversation path.
  globalThis.partitionBridge=(cmd,{message:m,events})=>{
    assert.equal(cmd,'data')
    assert.equal(m.owner,state.id)
    assert.deepEqual(m.sources,datasets.map(r=>r.id))
    assert.deepEqual(m.versions,datasets.map(r=>r.version))
    if(m.op==='list')return state.datasets
    assert.ok(['inspect','query'].includes(m.op))
    const request={...m}
    requests.push(request)
    const output=local(dir,"import runpy;runpy.run_module('data_worker',run_name='__main__')",
      {...m,files,skipped,version,cache:join(dir,'cache'),scratch:join(dir,'scratch'),
        memory:256<<20,maxSpill:64<<20,threads:2})
    for(const line of output.trim().split('\n')){
      const frame=JSON.parse(line)
      if(frame.error){
        request.error=frame.error
        throw Error(frame.error)
      }
      if(frame.result)return request.result=frame.result
      events.onmessage(frame)
    }
    assert.fail('Worker exited without a result')
  }
  async function ask(content,locale='en'){
    state.messages.push({role:'user',content,datasets:state.datasets})
    const answer=await app.analyzeData(state,locale,{signal:new AbortController().signal,
      phase:s=>phases.push(s),ui:(en,he)=>locale==='he'?he:en,hasModel:false,
      call:()=>assert.fail('unexpected model call')})
    state.messages.push({role:'assistant',state:'done',...answer})
    state.messages=JSON.parse(JSON.stringify(state.messages))
    return answer
  }
  return {ask,requests,phases}
}

test('real multi-file Parquet calculations across the desktop conversation and worker',
  {skip:!source&&'set SOULDEX_TEST_WORKER_SNAPSHOT to a completed worker audit'},async t=>{
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-partitions-')))
    t.after(()=>{delete globalThis.partitionBridge;rmSync(dir,{recursive:true,force:true})})
    for(const name of ['cache','scratch'])mkdirSync(join(dir,name))
    const app=await desktop()
    const {files,replacement,expected,first}=JSON.parse(local(dir,
      'import json,test_data_partitions as p;print(json.dumps(p.snapshot_projection()))'))
    const question='What are the sum and average of passages by sections where slot >= '+
      expected.minimum+' and sections <= '+expected.maximum+'?'

    await t.test('scoped English and Hebrew answers agree with independent SQLite results',async()=>{
      const {ask,requests,phases}=session(app,dir,files)
      const answer=await ask(question)
      assert.ok(answer.data?.complete,answer.content)
      assert.deepEqual(requests.map(m=>m.op),['inspect','query'])
      const catalog=requests[0].result
      assert.equal(catalog.total,files.length)
      assert.equal(catalog.partial,true)
      assert.equal(catalog.tables.length,96)
      assert.equal(catalog.partition.members,files.length)
      const schema=JSON.parse(app.planningSchema(catalog,question))
      assert.equal(schema.tables[0].id,'t0_0')
      assert.equal(schema.tables[0].allFiles,files.length)
      assert.equal(schema.tables.filter(s=>s.allFiles).length,1)
      assert.deepEqual(answer.data.rows,expected.grouped)
      assert.deepEqual(answer.data.counts,[{id:'t0_0',rows:String(expected.count)}])
      assert.equal(answer.data.verification.operations,1)
      assert.deepEqual(answer.data.plan.tables,['t0_0'])
      assert.equal(answer.data.approximate,false)
      assert.ok(answer.content.includes('Files included · '+files.length))
      const matched=expected.grouped.reduce((n,r)=>n+Number(r[1]),0)
      assert.ok(answer.content.includes('Matching rows · '+matched+' / '+expected.count))
      assert.ok(phases.some(s=>s.includes('Parquet files checked')))
      const follow=await ask('והמקסימום?','he')
      assert.deepEqual(follow.data?.rows,expected.followup,follow.content)
      assert.ok(follow.content.includes('קבצים שנכללו · '+files.length))
      assert.ok(phases.some(s=>s.includes('קובצי Parquet שנבדקו')))
      assert.equal(follow.data.plan.sql.split(' FROM ')[1],answer.data.plan.sql.split(' FROM ')[1])
      assert.ok(!JSON.stringify(follow).includes(dir))
    })

    await t.test('collection and single-member totals remain separate, even after caching',async()=>{
      const {ask,requests}=session(app,dir,files)
      const total=await ask('Sum passages')
      assert.deepEqual(total.data?.rows,[[String(expected.total)]],total.content)
      const repeat=await ask('Sum passages')
      assert.ok(repeat.data?.cached,repeat.content)
      assert.deepEqual(repeat.data.rows,total.data.rows)
      const only=await ask('SELECT count(*) AS n FROM t0')
      assert.deepEqual(only.data?.rows,[[String(first)]],only.content)
      assert.deepEqual(only.data.counts,[{id:'t0',rows:String(first)}])
      // Reusing the cached collection sum would silently expand the scope
      // of the user's last single-member question. Defer to the planner.
      const previous=requests.length
      const ambiguous=await ask('Sum passages')
      assert.equal(ambiguous.data,undefined)
      assert.deepEqual(requests.slice(previous).map(m=>m.op),['inspect'])
      const mixed=await ask('SELECT count(*) AS n FROM t0_0 a JOIN t0 b ON a.stamp = b.stamp')
      assert.equal(mixed.data,undefined)
      assert.equal(requests.at(-1).error,'data_schema')
    })

    await t.test('late schema change and skipped entries prevent implicit collection scans',async()=>{
      for(const make of [
        ()=>session(app,dir,[...files.slice(0,-1),replacement]),
        ()=>session(app,dir,files,{skipped:1})
      ]){
        const {ask,requests}=make()
        const answer=await ask(question)
        assert.equal(answer.data,undefined)
        assert.deepEqual(requests.map(m=>m.op),['inspect'])
        assert.equal(requests[0].result.partition,undefined)
      }
    })

    await t.test('an explicitly named member beyond the preview stays distinct from the collection',async()=>{
      const count=files.length,last='t'+(count-1)
      for(const members of [files,[...files.slice(0,-1),replacement]]){
        const {ask,requests}=session(app,dir,members)
        const sql='SELECT /* '+' '.repeat(1800)+' */ count(*) AS rows_read FROM "'+last.toUpperCase()+'"'
        const answer=await ask(sql)
        const catalog=requests[0].result
        assert.ok(catalog.partial)
        assert.equal(catalog.tables[0].id,last)
        assert.equal(JSON.parse(app.planningSchema(catalog,sql)).tables[0].id,last)
        const lines=String(expected.count-Math.floor(expected.count*(count-1)/count))
        assert.deepEqual(answer.data?.rows,[[lines]],answer.content)
        assert.deepEqual(answer.data.plan.tables,[last])
        assert.deepEqual(answer.data.counts,[{id:last,rows:lines}])
        // A new turn in the serialized chat must still inspect the same
        // member even when the source IDs are absent from the new question.
        await ask('ומה לגבי הממוצע?', 'he')
        assert.equal(requests.at(-1).op,'inspect')
        assert.equal(requests.at(-1).result.tables[0].id,last)
        const absent=await ask('SELECT count(*) AS rows_read FROM t'+count)
        assert.equal(absent.data,undefined)
        assert.equal(requests.at(-1).op,'inspect')
        const bad=await ask('SELECT count(*) AS rows_read FROM '+last+'_1')
        assert.equal(bad.data,undefined)
        assert.equal(requests.at(-1).error,'data_table')
      }
    })

    await t.test('two grants cannot be silently treated as one collection',async()=>{
      const {ask,requests}=session(app,dir,files,{split:true})
      const answer=await ask(question)
      assert.equal(answer.data,undefined)
      assert.deepEqual(requests.map(m=>m.op),['inspect'])
      assert.equal(requests[0].result.partition.members,files.length)
    })
  })
