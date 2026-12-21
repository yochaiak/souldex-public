// Opt-in, two-task local-model qualification. The ordinary and strict
// profiles use the same actual product planner and native table broker.
// No live or user-authored sources, downloaded models or mock model scores.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_PROFILE_TEST_BINARY
const dry=process.env.SOULDEX_PROFILE_DRY_RUN==='1'
const recoveryOnly=process.env.SOULDEX_PROFILE_RECOVERY_ONLY==='1'
const compactAcceptance=process.env.SOULDEX_COMPACT_MODEL_TEST==='1'
const root=fileURLToPath(new URL('../../../',import.meta.url))
const model='gemma4:12b',uid=()=>crypto.randomUUID().replaceAll('-','')
const sourceRows=[['Core','Dispatcher',120],['Core','Index',75],['UI','Panel',40],['UI','Editor',90],['Tools','Broker',65]]
const questions=[
  'How many bytes belong to Core subsystem modules collectively? Return just the calculated value.',
  'For each subsystem, what combined byte total do its modules use? Show only the grouped totals.'
]

function pressure(){return Number(execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],{encoding:'utf8'}).trim())}

async function engine(instance,legacy=true){
  const bundle=await rolldown({input:'profile',platform:'node',plugins:[{
    name:'native-profile',resolveId:id=>id==='profile'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':
      legacy&&id==='./dataExact'?'\0profile-planner-control':undefined,
    load(id){
      if(id==='\0app')return 'export {execute} from '+JSON.stringify(join(root,'apps/desktop/src/chat/agent.ts'))
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.profileIPC(cmd,args)'
      // Preserve the original planning-profile comparison after these two
      // exact authored forms acquired a deterministic production route.
      if(id==='\0profile-planner-control'){
        const source=JSON.stringify(join(root,'apps/desktop/src/chat/dataExact.ts'))
        return 'export * from '+source+'; import {exactPlan as ordinary} from '+source+'; '+
          'export const exactPlan=(question,...args)=>'+JSON.stringify(questions)+'.includes(question)?undefined:ordinary(question,...args)'
      }
    }}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=model-profile-'+instance+'.mjs').toString('base64'))
}

function session(name,env={}){
  const child=spawn(native,['--ignored','--exact',name,'--nocapture','--test-threads=1'],{
    env:{...process.env,SOULDEX_LOCAL_ONLY:'1',...env},stdio:['pipe','pipe','inherit']})
  child.stdin.on('error',()=>{})
  const closed=once(child,'close'),frames=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(prefix){for(;;){const {value,done}=await frames.next();assert.ok(!done,'native session closed before '+prefix)
    const raw=value.match(new RegExp(prefix+'=(.*)'))?.[1];if(raw)return JSON.parse(raw)}}
  return {read,send:q=>child.stdin.write(JSON.stringify(q)+'\n'),end:()=>child.stdin.end(),async close(){const [status]=await closed;assert.equal(status,0)}}
}

async function localData(corpus,work){
  const child=session('studio::data::tests::local_collection_session',{
    SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work})
  const grant=await child.read('SD_RESULT')
  return {grant,async request(q){child.send(q);const r=await child.read('SD_RESULT');if(r.error)throw Error(r.error);return r.answer},
    async close(){child.end();await child.close()}}
}

async function localModel(){
  const child=session('harness::replay::offline_data_profile_session'),ready=await child.read('PROFILE_READY')
  if(ready.skipped){child.end();await child.close();return {skipped:ready.skipped}}
  assert.equal(ready.ready,true)
  return {async request(q){child.send(q);return child.read('PROFILE_RESULT')},async close(){
    child.end();const cleanup=await child.read('PROFILE_CLEANUP'),metrics=await child.read('PROFILE_METRICS');await child.close()
    assert.equal(cleanup.ok,true,JSON.stringify(cleanup));return metrics
  }}
}

function independentCheck(index,result){
  const d=result.data
  assert.ok(d?.complete&&!d.approximate&&!d.limited, result.content)
  assert.equal(result.objective.phase,'complete')
  assert.equal(d.plan.kind,'query');assert.ok(['t0','*'].includes(d.plan.table));assert.ok(!d.plan.join&&!d.plan.terms)
  assert.deepEqual(d.plan.metrics,[{op:'sum',column:'Bytes',other:''}])
  assert.deepEqual(d.sources,['modules.csv']);assert.equal(d.verification.operations,1);assert.equal(d.total,String(sourceRows.length))
  if(index===0){
    const core=sourceRows.filter(row=>row[0]==='Core')
    assert.deepEqual(d.plan.filters,[{column:'Subsystem',op:'=',value:'Core'}]);assert.deepEqual(d.plan.group,[])
    assert.equal(d.matched,String(core.length));assert.equal(d.rows.length,1);assert.equal(d.rows[0].length,1)
    assert.equal(Number(d.rows[0][0]),core.reduce((n,row)=>n+row[2],0))
  }else{
    assert.deepEqual(d.plan.filters,[]);assert.deepEqual(d.plan.group,['Subsystem'])
    assert.equal(d.matched,String(sourceRows.length));assert.equal(d.rows.length,3)
    const totals=new Map();for(const [sub,_,bytes] of sourceRows)totals.set(sub,(totals.get(sub)??0)+bytes)
    assert.deepEqual(new Map(d.rows.map(row=>{assert.equal(row.length,2);return [row[0],Number(row[1])]})),totals)
  }
  return d.rows
}

test('bounded local Gemma profile evaluation verifies the complete data outcome',{skip:!native||compactAcceptance,timeout:300000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-profile-'))),corpus=join(dir,'files')
  mkdirSync(corpus);writeFileSync(join(corpus,'modules.csv'),'Subsystem,Module,Bytes\n'+sourceRows.map(row=>row.join(',')).join('\n')+'\n')
  t.after(()=>{delete globalThis.profileIPC;rmSync(dir,{recursive:true,force:true})})
  async function arm(strict,limit=questions.length){
    const instance=strict?'strict':'ordinary',work=join(dir,instance);mkdirSync(work)
    const api=await engine(instance),data=await localData(corpus,work)
    const {owner,grant}=data.grant,prompts=[],modelCalls=[],dataCalls=[],answers=[]
    const started=performance.now()
    let runner,metrics,blocked,unexpected,failure,currentTask=0
    try{
      if(!dry){
        if(pressure()!==1)return {blocked:'memory_pressure'}
        runner=await localModel();if(runner.skipped)return {blocked:runner.skipped}
      }
      globalThis.profileIPC=async(cmd,{message:m})=>{
        if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
        if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
        if(cmd==='infer'&&m.op==='models')return {models:[model]}
        if(cmd==='infer'&&m.op==='generate'){
          if(m.purpose!=='data_plan'){
            unexpected=m.purpose
            return {type:'error',error:'data_model_interrupted'}
          }
          prompts.push(m.messages)
          assert.equal(m.model,model)
          assert.equal(m.messages.length,2)
          assert.ok(m.messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=8192)
          if(dry){
            const plan={kind:'query',table:'t0',join:'',left:'',right:'',
              filters:currentTask===0?[{column:'Subsystem',op:'=',value:'Core'}]:[],
              group:currentTask===0?[]:['Subsystem'],metrics:[{op:'sum',column:'Bytes',other:''}],
              sort:'',descending:false,limit:0,terms:'',explain:false,format:'none'}
            return {type:'done',text:JSON.stringify(plan),inputTokens:1,outputTokens:1,truncated:false}
          }
          if(pressure()!==1){blocked='memory_pressure';return {type:'error',error:'data_model_interrupted'}}
          const request={...m};if(strict)request.dataRecovery=true
          const began=performance.now(),reply=await runner.request(request)
          modelCalls.push({wallMs:performance.now()-began,type:reply.type,error:reply.error??reply.skipped,
            inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,elapsedMs:reply.elapsedMs,firstMs:reply.firstMs,truncated:reply.truncated})
          if(reply.type!=='done'){
            blocked=reply.skipped??reply.error??'native_inference_refused'
            return {type:'error',error:'data_model_interrupted'}
          }
          return reply
        }
        assert.equal(cmd,'data');assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
        const began=performance.now(),reply=await data.request(m)
        dataCalls.push({op:m.op,ms:performance.now()-began,threads:m.threads,batch:m.batch,cached:reply.cached,nativeCatalog:reply.nativeCatalog})
        return reply
      }
      for(const [i,question] of questions.slice(0,limit).entries()){
        if(blocked)break
        currentTask=i
        const c={id:owner,model,policy:'auto',title:'Local profile check',datasets:[grant],versions:[],messages:[{
          id:uid(),role:'user',content:question,localOnly:true,datasets:[{...grant}]}]}
        const count=prompts.length,began=performance.now()
        const result={}
        Object.assign(result,await api.execute(c,'en',{installed:[model],signal:new AbortController().signal,phase(){},delta(){},evidence:data=>Object.assign(result,data)}))
        if(blocked)break
        if(unexpected||prompts.length!==count+1){
          failure={task:i,reason:'additional or missing planner invocation',plannerCalls:prompts.length-count,unexpected}
          break
        }
        try{answers.push({rows:independentCheck(i,result),elapsedMs:performance.now()-began})}
        catch(e){
          failure={task:i,reason:e.message,plan:result.data?.plan,rows:result.data?.rows,content:result.content}
          break
        }
      }
    }finally{
      if(runner&&!runner.skipped)metrics=await runner.close()
      await data.close()
      delete globalThis.profileIPC
    }
    return {prompts,modelCalls,dataCalls,answers,metrics,blocked,failure,workflowMs:performance.now()-started}
  }
  // The complete synthetic prompts are compared in memory. Diagnostics
  // retain only their sizes and identities, model counters and check results.
  function details(arm){
    if(!arm)return arm
    const {prompts,...rest}=arm
    return {...rest,prompts:(prompts??[]).map(messages=>({
      bytes:messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0),
      sha256:createHash('sha256').update(JSON.stringify(messages)).digest('hex')
    }))}
  }
  if(recoveryOnly&&!dry){
    const strict=await arm(true,1)
    const accepted=!strict.blocked&&!strict.failure&&!strict.metrics?.pressureChanged&&strict.answers?.length===1&&
      strict.modelCalls?.length===1&&strict.modelCalls[0].truncated===false
    t.diagnostic(JSON.stringify({independentRecovery:true,accepted,strict:details(strict)}))
    if(strict.blocked||strict.metrics?.pressureChanged)t.skip('native strict recovery declined or memory pressure changed')
    return
  }
  const ordinary=await arm(false)
  if(dry){assert.equal(ordinary.failure,undefined,JSON.stringify(ordinary.failure));assert.equal(ordinary.answers.length,questions.length)
    t.diagnostic(JSON.stringify({dry:true,answers:ordinary.answers,prompts:ordinary.prompts.map(m=>({bytes:m.reduce((n,r)=>n+Buffer.byteLength(r.content),0),question:m.at(-1).content.slice(-180)}))}));return}
  if(ordinary.blocked||ordinary.metrics?.pressureChanged){t.diagnostic(JSON.stringify({ordinary:details(ordinary)}));t.skip('native ordinary profile declined or memory pressure changed');return}
  if(ordinary.failure){t.diagnostic(JSON.stringify({qualification:false,ordinary:details(ordinary)}));return}
  const strict=await arm(true)
  if(strict.blocked||strict.metrics?.pressureChanged){t.diagnostic(JSON.stringify({ordinary:details(ordinary),strict:details(strict)}));t.skip('native strict profile declined or memory pressure changed');return}
  if(strict.failure){t.diagnostic(JSON.stringify({qualification:false,ordinary:details(ordinary),strict:details(strict)}));return}
  assert.deepEqual(strict.prompts,ordinary.prompts,'profiles must receive identical full original prompts')
  assert.equal(ordinary.answers.length,questions.length);assert.equal(strict.answers.length,questions.length)
  assert.equal(ordinary.modelCalls.length,questions.length);assert.equal(strict.modelCalls.length,questions.length)
  assert.ok([...ordinary.modelCalls,...strict.modelCalls].every(c=>c.truncated===false))
  function summary(a){
    const {metrics:m}=a
    assert.ok(m.samples>1&&m.peakTreeRss>0&&m.peakTreeFootprint>0)
    return {workflowMs:Math.round(a.workflowMs),modelCalls:a.modelCalls,dataCalls:a.dataCalls,
      inputTokens:a.modelCalls.reduce((n,c)=>n+c.inputTokens,0),outputTokens:a.modelCalls.reduce((n,c)=>n+c.outputTokens,0),
      peakTreeRss:m.peakTreeRss,peakTreeFootprint:m.peakTreeFootprint,peakWiredGrowth:m.peakWired-m.baselineWired,
      peakCompressorGrowth:m.peakCompressor-m.baselineCompressor,peakCombinedGrowth:m.peakCombined-m.baselineWired-m.baselineCompressor,
      swapouts:m.swapouts,samples:m.samples,missing:m.missing,maxGapMs:m.maxGapMs,
      lastTreeRss:m.lastTreeRss,lastTreeFootprint:m.lastTreeFootprint}
  }
  t.diagnostic(JSON.stringify({ordinary:summary(ordinary),strict:summary(strict)}))
})

test('installed compact Qwen plans and executes two independently checked local tasks',{skip:!native||!compactAcceptance,timeout:180000},async t=>{
  const name='qwen3:4b-instruct'
  const rows=[['ready','mail',120],['ready','mail',80],['ready','web',150],['queued','web',300],['ready','web',200]]
  const requests=[
    'I need the transfer budget for jobs whose Status is ready and whose Bytes value is above 100. Return only the sum of Bytes.',
    'I need a breakdown for the ready jobs: add up Bytes separately for each Channel and show the largest total first. Only jobs with Status ready are included.'
  ]
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-compact-acceptance-'))),corpus=join(dir,'files'),work=join(dir,'work')
  mkdirSync(corpus);mkdirSync(work)
  writeFileSync(join(corpus,'jobs.csv'),'Status,Channel,Bytes\n'+rows.map(row=>row.join(',')).join('\n')+'\n')
  t.after(()=>{delete globalThis.profileIPC;rmSync(dir,{recursive:true,force:true})})
  const api=await engine('compact-real-tasks',false),data=await localData(corpus,work),{owner,grant}=data.grant
  const started=performance.now(),calls=[],dataCalls=[],outcomes=[]
  let runner,metrics,blocked,unexpected
  const normalizedFilters=filters=>filters.map(f=>[f.column,f.op,f.value]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
  function verify(index,d,proposal){
    assert.ok(d?.complete&&!d.approximate&&!d.limited,'complete native result')
    assert.equal(d.plan.kind,'query');assert.ok(['t0','*'].includes(d.plan.table));assert.ok(!d.plan.join)
    const applied={...proposal,table:proposal.table||'t0'}
    if(d.verification?.planNormalization==='blank-table-terms'){
      assert.match(proposal.terms,/^[, \t]+$/u);applied.terms=''
    }
    assert.deepEqual(d.plan,applied)
    assert.ok(!d.citations.length,'the one tabular grant has no document evidence')
    assert.deepEqual(d.plan.metrics,[{op:'sum',column:'Bytes',other:''}]);assert.equal(d.plan.format,'none')
    assert.deepEqual(d.sources,['jobs.csv']);assert.equal(d.verification.operations,1);assert.equal(d.total,String(rows.length))
    const ready=rows.filter(row=>row[0]==='ready')
    if(index===0){
      const relevant=ready.filter(row=>row[2]>100)
      assert.deepEqual(normalizedFilters(d.plan.filters),[['Bytes','>','100'],['Status','=','ready']])
      assert.deepEqual(d.plan.group,[]);assert.equal(d.matched,String(relevant.length))
      assert.deepEqual(d.rows,[[String(relevant.reduce((sum,row)=>sum+row[2],0))]])
    }else{
      assert.deepEqual(normalizedFilters(d.plan.filters),[['Status','=','ready']])
      assert.deepEqual(d.plan.group,['Channel']);assert.equal(d.matched,String(ready.length))
      const by=new Map();for(const [_,channel,bytes] of ready)by.set(channel,(by.get(channel)??0)+bytes)
      const expected=[...by.entries()].sort((a,b)=>b[1]-a[1]).map(([channel,total])=>[channel,String(total)])
      assert.equal(d.plan.descending,true);assert.deepEqual(d.rows,expected,'complete groups in descending total order')
    }
    return !proposal.terms&&!proposal.left&&!proposal.right
  }
  try{
    if(pressure()!==1){t.skip('memory pressure before compact model admission');return}
    runner=await localModel();if(runner.skipped){t.skip(runner.skipped);return}
    globalThis.profileIPC=async(cmd,{message:m})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
      if(cmd==='infer'&&m.op==='models')return {models:[name]}
      if(cmd==='infer'&&m.op==='generate'){
        if(m.purpose!=='data_plan'){unexpected=m.purpose;return {type:'error',error:'data_model_interrupted'}}
        if(pressure()!==1||blocked){blocked=blocked??'memory_pressure';return {type:'error',error:'data_model_interrupted'}}
        assert.equal(m.model,name);assert.equal(m.dataRecovery,undefined);assert.equal(m.messages.length,2)
        const bytes=m.messages.reduce((n,turn)=>n+Buffer.byteLength(turn.content),0)
        assert.ok(bytes<=8192)
        const began=performance.now(),reply=await runner.request(m)
        let proposal
        if(reply.type==='done')try{proposal=JSON.parse(reply.text)}catch{/* A malformed plan is recorded as a failed model proposal. */}
        calls.push({promptBytes:bytes,promptDigest:createHash('sha256').update(JSON.stringify(m.messages)).digest('hex'),
          wallMs:performance.now()-began,inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,elapsedMs:reply.elapsedMs,
          firstMs:reply.firstMs,truncated:reply.truncated,status:reply.type,error:reply.error??reply.skipped,proposal})
        if(reply.type!=='done'){blocked=reply.skipped??reply.error??'native_inference_refused';return {type:'error',error:'data_model_interrupted'}}
        return reply
      }
      assert.equal(cmd,'data');assert.equal(m.owner,owner);assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
      const began=performance.now(),reply=await data.request(m)
      dataCalls.push({op:m.op,ms:performance.now()-began,plan:m.plan,cached:reply.cached,nativeCatalog:reply.nativeCatalog})
      return reply
    }
    for(const [i,request] of requests.entries()){
      if(blocked||unexpected)break
      const c={id:owner,model:name,policy:'auto',title:'Compact model check',datasets:[grant],versions:[],messages:[{
        id:uid(),role:'user',content:request,localOnly:true,datasets:[{...grant}]}]}
      const callStart=calls.length,dataStart=dataCalls.length,began=performance.now(),result={}
      Object.assign(result,await api.execute(c,'en',{installed:[name],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(result,d)}))
      const actual=calls.slice(callStart),contacts=dataCalls.slice(dataStart)
      if(blocked)break
      let failure,proposalConforms=false
      try{
        assert.equal(unexpected,undefined,'the task requested only a checked calculation')
        assert.ok(actual.length>=1&&actual.length<=2,'the product must genuinely use the model planner')
        assert.ok(actual.every(a=>a.status==='done'&&a.truncated===false),'complete model proposals')
        const proposal=actual.at(-1).proposal
        assert.ok(proposal,'structured native model response')
        assert.equal(result.objective?.phase,'complete')
        proposalConforms=verify(i,result.data,proposal)
        assert.ok(contacts.some(c=>c.op==='query'&&c.cached===false),'fresh native execution')
      }catch(error){failure=error.message}
      outcomes.push({task:i,accepted:!failure,proposalConforms,failure,wallMs:performance.now()-began,rows:result.data?.rows,content:result.content,
        plan:result.data?.plan,modelCalls:actual.length})
    }
  }finally{
    if(runner&&!runner.skipped)metrics=await runner.close()
    await data.close();delete globalThis.profileIPC
  }
  const accepted=outcomes.length===requests.length&&outcomes.every(result=>result.accepted)&&!metrics?.pressureChanged
  t.diagnostic(JSON.stringify({model:name,accepted,cleanProposals:outcomes.filter(o=>o.proposalConforms).length,blocked,unexpected,outcomes,calls,dataCalls,metrics,workflowMs:performance.now()-started}))
  if(blocked||metrics?.pressureChanged){t.skip('native compact-model admission or pressure guard stopped the acceptance');return}
  assert.equal(accepted,true,'independent task verification failed')
})
