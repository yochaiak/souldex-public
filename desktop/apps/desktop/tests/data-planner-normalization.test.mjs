// The first two proposals below are the actual captured compact-model
// outputs on the five-row jobs fixture. Replaying them does not invoke a
// language model or earn model-learning credit. The native worker and
// authorization/verifier path execute normally.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url)),native=process.env.SOULDEX_DATA_TEST_BINARY
const uid=()=>crypto.randomUUID().replaceAll('-','')
const first={descending:false,explain:false,filters:[{column:'Status',op:'=',value:'ready'},{column:'Bytes',op:'>',value:'100'}],
  format:'none',group:[],join:'',kind:'query',left:'',limit:0,metrics:[{column:'Bytes',op:'sum',other:''}],right:'',sort:'',table:'t0',terms:','}
const second={...first,descending:true,filters:[{column:'Status',op:'=',value:'ready'}],group:['Channel'],sort:'sum(Bytes)',terms:''}
const cleanFirst={...first,terms:''}
const rows=[['ready','mail',120],['ready','mail',80],['ready','web',150],['queued','web',300],['ready','web',200]]
const questions=[
  'I need the transfer budget for jobs whose Status is ready and whose Bytes value is above 100. Return only the sum of Bytes.',
  'I need a breakdown for the ready jobs: add up Bytes separately for each Channel and show the largest total first. Only jobs with Status ready are included.',
  'What is the required transfer budget for ready jobs when Bytes exceeds 100? Provide only the combined Bytes.'
]
async function engine(mode){
  const bundle=await rolldown({input:'normalization',platform:'node',plugins:[{name:'native-transport',
    resolveId:id=>id==='normalization'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':
      mode!=='canonical'&&id==='./dataPlanNormalization'?'\0fixed-control':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataPlanNormalization'].map(name=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.normalizationIPC(cmd,args)'
      if(id==='\0fixed-control'){
        const source=JSON.stringify(join(root,'apps/desktop/src/chat/dataPlanNormalization.ts'))
        return 'export * from '+source+'; import {unusedTableTerms} from '+source+'; '+
          'export function normalizeTableTerms(plan,catalog,refs){'+(mode==='strict'?'if(unusedTableTerms(plan,catalog,refs))throw Error("data_plan");':'')+'return false}'
      }
    }}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=planner-normalization-'+mode+'.mjs').toString('base64'))
}

test('only proven unused delimiter placeholders can be normalized',async()=>{
  const {normalizeTableTerms}=await engine('canonical')
  const grant={id:'a'.repeat(32),version:'v',files:1,formats:{csv:1}}
  const columns=[{name:'Status',type:'VARCHAR'},{name:'Bytes',type:'BIGINT'}],catalog={version:'v',partial:false,skipped:0,total:1,
    tables:[{id:'t0',kind:'table',name:'jobs.csv',columns,columnCount:2,warnings:[]}]}
  for(const terms of [',',' , ,\t',' ']){
    const plan={...first,terms};assert.equal(normalizeTableTerms(plan,catalog,[grant]),true);assert.deepEqual(plan,cleanFirst)
  }
  for(const terms of ['ready','ready,',',web','%',',\n','"comma"']){
    const plan={...first,terms};assert.equal(normalizeTableTerms(plan,catalog,[grant]),false);assert.equal(plan.terms,terms)
  }
  const changed=[
    {catalog:{...catalog,partial:true}},{catalog:{...catalog,skipped:1}},
    {catalog:{...catalog,total:2,tables:[...catalog.tables,{...catalog.tables[0],id:'t1',kind:'document'}]}},
    {catalog:{...catalog,version:'different'}},{grant:{...grant,live:true}},{grant:{...grant,skipped:1}},
    {grant:{...grant,files:2}},{grant:{...grant,formats:undefined}},{grant:{...grant,formats:{pdf:1}}},
    {plan:{...first,kind:'search'}},{plan:{...first,join:'t1'}},{plan:{...first,program:'custom'}},
    {plan:{...first,table:'*'}},{plan:{...first,format:'xlsx'}},{plan:{...first,metrics:[]}},
    {catalog:{...catalog,tables:[{...catalog.tables[0],columnCount:3}]}}
  ]
  for(const change of changed){
    const plan=structuredClone(change.plan??first),original=structuredClone(plan)
    assert.equal(normalizeTableTerms(plan,change.catalog??catalog,[change.grant??grant]),false,JSON.stringify(change))
    assert.deepEqual(plan,original)
  }
})

test('actual-model plan replay preserves verified native answers and avoids unnecessary repair and cache misses',{skip:!native,timeout:30000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-plan-quality-'))),corpus=join(dir,'files');mkdirSync(corpus)
  writeFileSync(join(corpus,'jobs.csv'),'Status,Channel,Bytes\n'+rows.map(row=>row.join(',')).join('\n')+'\n')
  t.after(()=>{delete globalThis.normalizationIPC;rmSync(dir,{recursive:true,force:true})})
  async function arm(mode){
    const work=join(dir,mode);mkdirSync(work)
    const api=await engine(mode),broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{
      env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work},stdio:['pipe','pipe','inherit']})
    const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
    async function read(){for(;;){const {value,done}=await frames.next();assert.ok(!done);const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}}
    async function request(m){broker.stdin.write(JSON.stringify(m)+'\n');const result=await read();if(result.error)throw Error(result.error);return result.answer}
    const {owner,grant}=await read(),calls=[],queryCalls=[],answers=[]
    let index=0,attempt=0
    const started=performance.now()
    globalThis.normalizationIPC=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='infer'&&m.op==='models')return {models:['captured-plan']}
      if(cmd==='infer'&&m.op==='generate'){
        assert.equal(m.purpose,'data_plan')
        if(attempt){assert.equal(mode,'strict');assert.match(m.messages.at(-1).content,/Recheck the field bindings/);assert.match(m.messages.at(-1).content,/"terms":","/)}
        const proposal=index===1?second:index===0&&attempt===0?first:cleanFirst
        calls.push({question:index,attempt,proposal});attempt++
        return {type:'done',text:JSON.stringify(proposal),inputTokens:0,outputTokens:0,truncated:false}
      }
      assert.equal(cmd,'data');assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      const began=performance.now(),r=await request(m)
      if(m.op==='query')queryCalls.push({plan:m.plan,cached:r.cached,ms:performance.now()-began})
      return r
    }
    try{
      for(index=0;index<questions.length;index++){
        attempt=0
        const c={id:owner,model:'captured-plan',policy:'auto',title:'Structured result',datasets:[grant],versions:[],messages:[
          {id:uid(),role:'user',content:questions[index],localOnly:true,datasets:[{...grant}]}]}
        const answer={}
        Object.assign(answer,await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(answer,d)}))
        assert.equal(answer.objective.phase,'complete');assert.ok(answer.data?.complete&&!answer.data.approximate&&!answer.data.limited)
        const d=answer.data,ready=rows.filter(row=>row[0]==='ready')
        assert.deepEqual(d.sources,['jobs.csv']);assert.equal(d.total,String(rows.length));assert.equal(d.verification.operations,1)
        assert.deepEqual(d.plan,index===1?second:mode==='ordinary'&&index===0?first:cleanFirst)
        assert.equal(d.verification.planNormalization,mode==='canonical'&&index===0?'blank-table-terms':undefined)
        if(index===1){
          const totals=new Map();for(const [_,channel,bytes] of ready)totals.set(channel,(totals.get(channel)??0)+bytes)
          assert.deepEqual(d.rows,[...totals].sort((a,b)=>b[1]-a[1]).map(([key,n])=>[key,String(n)]));assert.equal(d.matched,String(ready.length))
        }else{
          const selected=ready.filter(row=>row[2]>100)
          assert.deepEqual(d.rows,[[String(selected.reduce((sum,row)=>sum+row[2],0))]]);assert.equal(d.matched,String(selected.length))
        }
        answers.push(d)
      }
    }finally{delete globalThis.normalizationIPC;broker.stdin.end();const [status]=await closed;assert.equal(status,0)}
    return {calls,queryCalls,answers,ms:performance.now()-started}
  }
  const ordinary=await arm('ordinary'),strict=await arm('strict'),canonical=await arm('canonical')
  for(const [i,answer] of ordinary.answers.entries())for(const other of [strict.answers[i],canonical.answers[i]]){
    for(const field of ['rows','columns','total','matched','sql','parameters','sources','citations'])assert.deepEqual(other[field],answer[field],field)
  }
  assert.equal(ordinary.calls.length,3);assert.equal(strict.calls.length,4);assert.equal(canonical.calls.length,3)
  assert.deepEqual(ordinary.queryCalls.map(c=>c.cached),[false,false,false])
  assert.deepEqual(strict.queryCalls.map(c=>c.cached),[false,false,true])
  assert.deepEqual(canonical.queryCalls.map(c=>c.cached),[false,false,true])
  const summary=arm=>({capturedOrScriptedProposals:arm.calls.length,fresh:arm.queryCalls.filter(c=>c.cached===false).length,
    nativeQueries:arm.queryCalls.length,nativeQueryMs:Math.round(arm.queryCalls.reduce((n,c)=>n+c.ms,0)),turnSequenceMs:Math.round(arm.ms)})
  t.diagnostic(JSON.stringify({ordinary:summary(ordinary),strict:summary(strict),canonical:summary(canonical)}))
})
