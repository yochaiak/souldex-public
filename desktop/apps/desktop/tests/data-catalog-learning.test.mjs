// Actual native SQLite journal, source authorization, local worker, verifier
// and SOUL replay. Each subsequent calculation opens a new renderer and
// native broker over the same unchanged, explicitly granted source.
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
const uid=()=>crypto.randomUUID().replaceAll('-','')
async function engine(instance){
  const bundle=await rolldown({input:'catalog',platform:'node',plugins:[{
    name:'native-transport',resolveId:id=>id==='catalog'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','dataPolicy'].map(name=>
        'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.catalogIPC(cmd,args)'
    }}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=catalog-'+instance+'.mjs').toString('base64'))
}

async function session(corpus,work,env,mode,body){
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{
    env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work,
      SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode,...env},stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close'),frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(){for(;;){const {done,value}=await frames.next();assert.ok(!done,'native session closed')
    const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}}
  try{
    const first=await read()
    return await body(first,async(message)=>{
      broker.stdin.write(JSON.stringify(message)+'\n');const frame=await read()
      if(frame.error)throw Error(frame.error);return frame.answer
    })
  }finally{broker.stdin.end();const [status]=await closed;assert.equal(status,0)}
}

test('verified native schema metadata reduces repeated real worker launches across reopens',{skip:!native,timeout:90000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-catalog-'))),corpus=join(dir,'files')
  mkdirSync(corpus)
  const names=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py','data_program.py']
  const sizes=names.map(name=>statSync(join(root,'apps/desktop/scripts',name)).size),sum=sizes.reduce((a,b)=>a+b,0)
  const csv='Module,Bytes\n'+names.map((s,i)=>s+','+sizes[i]+'\n').join('')
  const source=join(corpus,'modules.csv');writeFileSync(source,csv)
  t.after(()=>{delete globalThis.catalogIPC;rmSync(dir,{recursive:true,force:true})})
  const questions=[['Sum Bytes',sum],['Minimum Bytes',Math.min(...sizes)],['Maximum Bytes',Math.max(...sizes)],
    ['Maximum Bytes',Math.max(...sizes)],['Count rows where Bytes > 0',sizes.length],['Count distinct Module',names.length],
    ['Sum Bytes where Bytes > 1',sum]]
  async function arm(mode){
    const work=join(dir,mode),qa=join(work,'.souldex-qa-collection-'+uid())
    mkdirSync(work,{mode:0o700});mkdirSync(qa,{mode:0o700})
    writeFileSync(join(qa,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600})
    const env={SOULDEX_TEST_DOCUMENT_SESSION:qa,SOULDEX_TEST_OPERAND_JOURNAL:'1'},turns=[]
    let created=false,workflowMs=0,originalGrant
    try{
      for(const [i,[question,expected]] of questions.entries()){
        const api=await engine(mode+'-'+i),start=performance.now()
        let probeMs=0
        await session(corpus,work,env,i?'attach':'create',async(first,send)=>{
          const {owner,grant}=first;created=true
          if(i)assert.deepEqual(grant,originalGrant);else originalGrant=grant
          const common={owner,sources:[grant.id],versions:[grant.version]}
          let c=i?(await send({...common,op:'journal_load'}))[0]:{id:owner,model:'controlled',policy:'auto',title:'Catalog learning',updated:Date.now(),datasets:[grant],messages:[],versions:[]}
          assert.equal(c.messages.length,i*2)
          const dataContacts=[],replays=[]
          const user={role:'user',id:uid(),content:question,localOnly:true,datasets:[{...grant}]}
          c={...c,messages:[...c.messages,user]}
          let decision
          globalThis.catalogIPC=async(cmd,{message:m,observation})=>{
            if(cmd==='context_state'){
              const startReplay=performance.now()
              const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
                input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
              const result=JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1]);replays.push({ms:performance.now()-startReplay,contacts:result.contacts})
              return result
            }
            if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
            if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
            if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
            assert.equal(cmd,'data','no live or scripted planner is required by exact operations')
            assert.equal(m.owner,owner);assert.deepEqual(m.sources,common.sources);assert.deepEqual(m.versions,common.versions)
            const nativeRequest={...m}
            if(m.op==='inspect'&&(mode==='ordinary'||mode==='adaptive'&&i>0&&!decision.native))delete nativeRequest.nativeCatalog
            const startContact=performance.now(),r=await send(nativeRequest)
            dataContacts.push({op:m.op,ms:performance.now()-startContact,descriptor:r.nativeCatalog,cached:r.cached,
              ...(m.op==='query'?{rows:r.counts?.[0]?.rows,requested:[m.threads,m.batch],applied:r.executionBudget}: {})})
            return r
          }
          const started=performance.now()
          if(mode==='adaptive'){
            decision=await api.catalogStrategy(c,grant.version)
            assert.equal(decision.native,decision.recent)
            assert.equal(decision.native,decision.recent&&decision.linear>.25)
            if(i===2){assert.equal(decision.observations,2);assert.equal(decision.vote,21/64);assert.equal(decision.nonlinear,0)}
          }
          const answer={id:uid(),role:'assistant',state:'done',model:c.model}
          const output=await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,phase(){},delta(){},evidence:data=>Object.assign(answer,data)})
          Object.assign(answer,output)
          assert.ok(answer.data?.complete,answer.content)
          assert.equal(answer.objective.phase,'complete')
          const expectedRow=question==='Count distinct Module'?[String(new Set(names).size),String(names.length)]:
            question==='Sum Bytes where Bytes > 1'?[String(sizes.filter(n=>n>1).length),String(sizes.filter(n=>n>1).reduce((a,b)=>a+b,0))]:[String(expected)]
          assert.deepEqual(answer.data.rows[0],expectedRow,question)
          assert.equal(answer.inputTokens+answer.outputTokens,0)
          const inspected=dataContacts.filter(x=>x.op==='inspect')
          assert.equal(inspected.length,1,'new renderer has no in-memory schema')
          const marker=inspected[0].descriptor
          if(mode==='fixed')assert.equal(marker,i?'reused':'issued')
          if(mode==='ordinary')assert.equal(marker,undefined)
          if(mode==='adaptive')assert.equal(marker,i===0?'issued':decision.native?'reused':undefined)
          if(marker==='reused')assert.equal(answer.data.verification.schemaReused,true)
          if(marker)assert.equal(answer.data.verification.nativeCatalog,marker)
          if(i===3)assert.equal(answer.data.cached,true,'a repeated query cannot teach new competence')
          if(mode==='adaptive'&&i===4)assert.equal(decision.observations,0,'a cached result ends a fresh sequence')
          const turnMs=performance.now()-started
          if(mode==='adaptive'&&i===2){
            const probeStarted=performance.now()
            for(const alter of [s=>s.policy='off',s=>s.origin='fork',s=>s.cutoff=Date.now(),s=>s.editBoundary=s.messages.length-1,
              s=>s.messages[1].state='stopped',s=>s.messages[0].datasets[0].id=uid(),s=>s.messages[2].datasets[0].version='different']){
              const changed=structuredClone(c);alter(changed)
              assert.equal((await api.catalogStrategy(changed,grant.version)).native,false,String(alter))
            }
            probeMs=performance.now()-probeStarted
          }
          turns.push({question,decision,dataContacts,replays,ms:turnMs,receipt:answer.data})
          c.messages.push(answer)
          const saved=await send({...common,op:'journal_save',rev:c.rev??0,chat:c});assert.ok(saved.rev>0)
        })
        workflowMs+=performance.now()-start-probeMs
      }
    }finally{if(created)await session(corpus,work,env,'revoke',async first=>assert.equal(first.revoked,true))}
    return {turns,workflowMs}
  }
  const ordinary=await arm('ordinary'),fixed=await arm('fixed'),adaptive=await arm('adaptive')
  for(const [i,o] of ordinary.turns.entries())for(const a of [fixed.turns[i],adaptive.turns[i]]){
    assert.deepEqual(a.receipt.rows,o.receipt.rows)
    assert.deepEqual(a.dataContacts.filter(c=>c.op==='query').map(c=>c.requested),o.dataContacts.filter(c=>c.op==='query').map(c=>c.requested))
    assert.deepEqual(a.dataContacts.filter(c=>c.op==='query').map(c=>c.applied),o.dataContacts.filter(c=>c.op==='query').map(c=>c.applied))
  }
  function totals(arm){
    const contacts=arm.turns.flatMap(turn=>turn.dataContacts),replays=arm.turns.flatMap(turn=>turn.replays)
    const inspections=contacts.filter(c=>c.op==='inspect'),queries=contacts.filter(c=>c.op==='query')
    return {nativeContacts:contacts.length,workerInspections:inspections.filter(c=>c.descriptor!=='reused').length,
      metadataReuses:inspections.filter(c=>c.descriptor==='reused').length,queryLaunches:queries.length,
      freshQueries:queries.filter(c=>c.cached===false).length,contactMs:Math.round(contacts.reduce((n,c)=>n+c.ms,0)),
      turnMs:Math.round(arm.turns.reduce((n,t)=>n+t.ms,0)),workflowMs:Math.round(arm.workflowMs),
      replayCalls:replays.length,replayMs:Math.round(replays.reduce((n,r)=>n+r.ms,0)),
      applied:queries.map(c=>c.applied??null)}
  }
  const summary={ordinary:totals(ordinary),fixed:totals(fixed),adaptive:totals(adaptive),decisions:adaptive.turns.map(t=>t.decision)}
  t.diagnostic(JSON.stringify(summary))
  assert.equal(summary.ordinary.workerInspections,questions.length)
  assert.equal(summary.fixed.workerInspections,1)
  assert.ok(summary.adaptive.workerInspections>summary.fixed.workerInspections)
  assert.ok(summary.adaptive.workerInspections<summary.ordinary.workerInspections)
})
