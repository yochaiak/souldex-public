import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync,appendFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'
import {ask as askBrowser,hash,launchNativeChatRenderer} from './fixtures/office-native.mjs'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const native=process.env.SOULDEX_DATA_TEST_BINARY
const uid=()=>crypto.randomUUID().replaceAll('-','')
const bundle=await rolldown({input:'affine',platform:'node',plugins:[{
  name:'native-transport',resolveId:id=>id==='affine'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load(id){
    if(id==='\0app')return ['agent','dataLaw','dataProjectiveProof','dataFractionalLawProof','dataLawFraction','dataLawComposition','dataSourceLawProof','documentContext','runtime'].map(name=>
      'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.affineIPC(cmd,args)'
  }
}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const {execute,affineRequest,affineEvaluation,verifiedProjective,projectiveWarning,verifiedFractionalLaw,fractionalLawWarning,
  fractionalLawTable,normalizeLawArgument,lawCompositionRequest,lawCompositionEvaluation,verifiedLawComposition,lawCompositionWarning,
  crossSourceLawRequest,sourceLawSegment,mapCoordinate,verifiedSourceLaw,verifiedCrossSourceLaw,sourceLawWarning,
  readableAnswer,requestKind}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('exact relation requests preserve direction, quoted fields and authored evaluations',()=>{
  assert.deepEqual(affineRequest('Find the exact linear relationship between Bytes and Bits. Evaluate at 5, -2.'),
    {fields:['Bytes','Bits'],arguments:['5','-2'],valid:true})
  assert.deepEqual(affineRequest('Learn the exact affine rule from "Research and development" to "Unit cost"; evaluate for 12'),
    {fields:['"Research and development"','"Unit cost"'],arguments:['12'],valid:true})
  assert.deepEqual(affineRequest('מצא את הקשר הליניארי המדויק בין X לבין Y. חשב עבור 5, -2.'),
    {fields:['X','Y'],arguments:['5','-2'],valid:true})
  assert.equal(affineRequest('Find exact linear relation between X and Y. Evaluate at 5.5').valid,false)
  assert.equal(affineRequest('Find exact linear relation between X and Y and Z').valid,false)
  assert.equal(affineRequest('What is the correlation between X and Y?'),undefined)
  assert.equal(affineRequest('Find exact affine relation from X to Y across all rows').fullTable,true)
  assert.deepEqual(affineEvaluation('Evaluate the learned relationship at 5, -2.'),{arguments:['5','-2'],valid:true})
  assert.deepEqual(affineEvaluation('Evaluate the learned relationship at 2/4, 6/-10, 0/5, 4/2.'),{arguments:['1/2','-3/5','0','2'],valid:true})
  assert.deepEqual(affineRequest('מצא את הקשר הליניארי המדויק בין X לבין Y. חשב עבור 1 / 2, -3/5, 0.'),
    {fields:['X','Y'],arguments:['1/2','-3/5','0'],valid:true})
  for(const invalid of ['1/0','0/0','1//2','1.5','1/-0','1/2/3','170141183460469231731687303715884105728/2',
    '1/-170141183460469231731687303715884105728','-170141183460469231731687303715884105728/-1']){
    assert.equal(normalizeLawArgument(invalid),undefined,invalid)
    assert.equal(affineEvaluation('Evaluate the learned relationship at '+invalid).valid,false)
  }
  assert.equal(normalizeLawArgument('-170141183460469231731687303715884105728/-170141183460469231731687303715884105728'),'1')
  assert.equal(normalizeLawArgument('2/-170141183460469231731687303715884105728'),'-1/85070591730234615865843651857942052864')
  assert.deepEqual(lawCompositionRequest('Compose the verified relationships from "Input and output" through Mid to Z. Evaluate at 2/4.'),
    {fields:['"Input and output"','Mid','Z'],arguments:['1/2'],valid:true})
  assert.deepEqual(lawCompositionRequest('הרכב את הקשרים המאומתים מ־X דרך Y אל Z. חשב עבור -3/5.'),
    {fields:['X','Y','Z'],arguments:['-3/5'],valid:true})
  assert.deepEqual(lawCompositionEvaluation('חשב את הקשר המורכב עבור 1/3, 0'),{arguments:['1/3','0'],valid:true})
  assert.deepEqual(lawCompositionEvaluation('Evaluate this composition at 1/3.'),{arguments:['1/3'],valid:true})
  assert.equal(lawCompositionRequest('Compose the verified relationships from X to Y to Z').valid,false)
})

async function run(files,question,locale='en',options={}){
  const base=realpathSync(mkdtempSync(join(tmpdir(),'souldex-affine-'))),corpus=join(base,'files'),work=join(base,'scratch')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  for(const [name,content] of Object.entries(files))writeFileSync(join(corpus,name),content)
  const session=options.restart||options.restartAt||options.revoke||options.revokeAt||options.browser?join(work,'.souldex-qa-collection-'+uid()):undefined
  if(session){mkdirSync(session,{mode:0o700});writeFileSync(join(session,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600,flag:'wx'})}
  let broker,closed,frames,tail=Promise.resolve()
  function start(mode='create'){
    const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
    for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
      'SOULDEX_TEST_OPERAND_JOURNAL','SOULDEX_TEST_MIXED_INVESTIGATION','SOULDEX_TEST_DUAL_LAW'])delete env[key]
    if(options.dual)env.SOULDEX_TEST_DUAL_LAW='1'
    if(session)Object.assign(env,{SOULDEX_TEST_DOCUMENT_SESSION:session,SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode,
      SOULDEX_TEST_OPERAND_JOURNAL:'1',SOULDEX_TEST_MIXED_INVESTIGATION:'1'})
    broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{env,stdio:['pipe','pipe','inherit']})
    closed=once(broker,'close');frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  }
  async function stop(){await tail;if(broker){broker.stdin.end();const [status]=await closed;assert.equal(status,0);broker=undefined}}
  start()
  async function receive(){for(;;){const {done,value}=await frames.next();assert.ok(!done);const raw=value.match(/SD_RESULT=(.*)/)?.[1];if(raw)return JSON.parse(raw)}}
  function request(m){
    const next=tail.then(async()=>{broker.stdin.write(JSON.stringify(m)+'\n');return receive()})
    tail=next.catch(()=>{});return next
  }
  try{
    const {owner,grant,grants=[grant],checkpoint}=await receive(),calls=[],restarts=[]
    const scope={owner,sources:grants.map(g=>g.id),versions:grants.map(g=>g.version)}
    assert.equal(grants.length,options.dual?2:1)
    const cipher=[]
    function replay(op,observation){
      const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
        {input:JSON.stringify({op,observation})+'\n',encoding:'utf8',timeout:5000})
      return JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
    }
    globalThis.affineIPC=async(cmd,{message:m,observation})=>{
      if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
      if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'test',tools:{data:true,soul:true,projectiveLaw:true,publicWeb:false}}
      // A turn with no model reads memory pressure instead of the tool list.
      if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
      if(cmd==='infer'&&m.op==='models')return {models:[]}
      if(['affine_state','polynomial_state','projective_state'].includes(cmd)){
        const op=cmd.slice(0,-6)
        cipher.push(observation)
        const start=performance.now()
        const result=replay(op,observation)
        calls.push({op,ms:performance.now()-start,bytes:Buffer.byteLength(JSON.stringify(observation)),status:result.status})
        if(options.mutate)appendFileSync(join(corpus,Object.keys(files)[0]),'99,999\n')
        if(options.tamper&&result.status==='learned')result.coefficients[1]=String(BigInt(result.coefficients[1])+1n)
        if(options.tamperProjective&&op==='projective'&&result.status==='learned')options.tamperProjective(result)
        if(options.tamperRational&&observation.evaluate.some(Array.isArray)&&result.status==='learned')options.tamperRational(result)
        if(options.tamperStage&&observation.evaluate.length&&result.status==='learned')options.tamperStage(op,observation,result)
        return result
      }
      assert.equal(cmd,'data','no language-model planning or generation is permitted for the authored operation')
      assert.equal(m.owner,owner)
      if(options.dual&&m.sources.length===1){
        const selected=grants.find(g=>g.id===m.sources[0]);assert.ok(selected)
        assert.deepEqual(m.versions,[selected.version])
      }else{
        assert.deepEqual(m.sources,scope.sources);assert.deepEqual(m.versions,scope.versions)
      }
      const start=performance.now(),frame=await request(m),d=frame.answer
      calls.push({op:m.op,ms:performance.now()-start,nativeMs:frame.nativeMs,cached:d?.cached,
        bytes:d?.rows?Buffer.byteLength(JSON.stringify(d.rows)):0,peak:d?.peakBytes,error:frame.error,
        ...(options.dual?{sources:m.sources}:{}),
        catalog:m.op==='inspect'?{tables:d?.tables,total:d?.total,partial:d?.partial,skipped:d?.skipped}:undefined})
      if(frame.error)throw Error(frame.error)
      return d
    }
    let c={id:owner,title:'Exact relationship',updated:Date.now(),policy:options.policy??'auto',datasets:grants,versions:[],messages:[]}
    const started=performance.now()
    const turns=[]
    for(const turn of (Array.isArray(question)?question:[question])){
      const content=typeof turn==='function'?turn(turns):turn
      if(options.restart&&turns.length===1||options.restartAt===turns.length){
        const saved=await request({...scope,op:'journal_save',rev:0,chat:c});assert.ok(saved.answer?.rev>0,JSON.stringify(saved))
        await stop();start('attach');const reopened=await receive()
        assert.deepEqual(reopened.grant,grant);assert.equal(reopened.checkpoint.binding,checkpoint.binding)
        const restored=await request({...scope,op:'journal_load'});assert.equal(restored.answer?.length,1,JSON.stringify(restored))
        c=restored.answer[0];assert.equal(c.messages.length,2*turns.length);restarts.push({saved:saved.answer,checkpoint:reopened.checkpoint})
      }
      if(turns.length===1){
        if(options.restore)c={...c,datasets:structuredClone(c.datasets)}
        if(options.forge){const v=c.messages[1].data.verification;(v.affine??v.polynomial).coefficients[1]='123456789'}
        if(options.forgeProjective)options.forgeProjective(c.messages[1].data.verification.projective,c.messages[1].data)
        if(options.forgeFractional)options.forgeFractional(c.messages[1].data.verification.affine??c.messages[1].data.verification.polynomial,c.messages[1].data)
        if(options.foreign)c.messages[0].datasets[0].id='different-grant'
        if(options.replaceQuestion)c.messages[0].content='Sum Y'
        if(options.changeAfter)appendFileSync(join(corpus,Object.keys(files)[0]),'99,999\n')
        if(options.revoke){const revoked=await request({...scope,op:'revoke'});assert.equal(revoked.answer?.ok,true,JSON.stringify(revoked))}
        if(options.detach)c={...c,datasets:[]}
      }
      if(options.alterAt===turns.length)options.alterHistory(c)
      if(options.changeAt===turns.length)appendFileSync(join(corpus,Object.keys(files)[0]),'99,999,999\n')
      if(options.revokeAt===turns.length){const revoked=await request({...scope,op:'revoke'});assert.equal(revoked.answer?.ok,true)}
      if(options.revokeSecondAt===turns.length){
        const row=grants[1],revoked=await request({owner,sources:[row.id],versions:[row.version],op:'revoke'})
        assert.equal(revoked.answer?.ok,true)
      }
      if(options.detachAt===turns.length)c={...c,datasets:[]}
      const before=calls.length,user={id:uid(),role:'user',content,localOnly:true,datasets:c.datasets.map(ref=>({...ref}))}
      c={...c,messages:[...c.messages,user]}
      const answer={id:uid(),role:'assistant',state:'done'}
      Object.assign(answer,await execute(c,locale,{installed:[],signal:new AbortController().signal,phase(){},delta(){},evidence:d=>Object.assign(answer,d)}))
      assert.equal(answer.inputTokens+answer.outputTokens,0)
      c={...c,messages:[...c.messages,answer]}
      turns.push({answer,calls:calls.slice(before)})
    }
    const elapsed=performance.now()-started
    let browser
    if(options.dualBrowser){
      // Keep the renderer journal in the test harness. Both source
      // acquisitions and exact evaluations still use the native broker.
      c.rev=1
      browser=await options.dualBrowser({owner,grants,calls,
        load:()=>structuredClone(c),
        sourceHashes:()=>Object.keys(files).map(name=>hash(readFileSync(join(corpus,name)))),
        invoke:async(cmd,args)=>{
          const m=args.message
          if(cmd==='context_state')return replay('context',args.observation)
          if(cmd==='studio'){
            if(m.op==='list')return [structuredClone(c)]
            if(m.op==='save'){
              assert.equal(m.id,owner);assert.equal(m.chat.id,owner)
              assert.equal(m.rev,c.rev)
              c={...structuredClone(m.chat),rev:c.rev+1}
              return {rev:c.rev}
            }
            if(m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
            if(m.op==='project_jobs')return {enabled:false,paused:false,jobs:[],more:null}
          }
          if(cmd==='data'&&m.op==='revoke'){
            assert.equal(m.owner,owner)
            assert.equal(m.sources.length,1)
            const grant=grants.find(g=>g.id===m.sources[0]);assert.ok(grant)
            const frame=await request({...m,versions:[grant.version]})
            if(frame.error)throw Error(frame.error)
            calls.push({op:'revoke',sources:m.sources})
            return frame.answer
          }
          return globalThis.affineIPC(cmd,args)
        }})
    }
    if(options.browser){
      const saved=await request({...scope,op:'journal_save',rev:0,chat:c});assert.ok(saved.answer?.rev>0,JSON.stringify(saved))
      const contextCalls=[]
      const send=async m=>{const frame=await request({...m,...scope});if(frame.error)throw Error(frame.error);return frame.answer}
      async function load(){const items=await send({op:'journal_load'});assert.equal(items.length,1);return items[0]}
      browser=await options.browser({owner,grant,scope,initial:await load(),calls,contextCalls,load,send,
        async reopen(){
          await stop();start('attach');const ready=await receive();assert.deepEqual(ready.grant,grant)
          assert.equal(ready.checkpoint.binding,checkpoint.binding)
          return {chat:await load(),checkpoint:ready.checkpoint}
        },
        invoke:async(cmd,args)=>{
          const m=args.message
          if(cmd==='context_state'){
            assert.deepEqual(Object.keys(args.observation),['channels'])
            const start=performance.now(),result=replay('context',args.observation)
            assert.equal(result.ok,true,JSON.stringify(result))
            contextCalls.push({observation:args.observation,result,ms:performance.now()-start});return result
          }
          if(cmd==='studio'&&m.op==='list')return [await load()]
          if(cmd==='studio'&&m.op==='save'){assert.equal(m.id,owner);assert.equal(m.chat.id,owner);return send({op:'journal_save',rev:m.rev,chat:m.chat})}
          if(cmd==='studio'&&m.op==='watch')return {enabled:false,paused:false,tasks:0,changes:0,state:'disabled',jobs:[]}
          if(cmd==='studio'&&m.op==='project_jobs')return {enabled:false,paused:false,jobs:[],more:null}
          if(cmd==='data'&&m.op==='revoke'){
            assert.equal(m.owner,owner);assert.deepEqual(m.sources,scope.sources)
            const answer=await send(m);calls.push({op:'revoke',answer});return answer
          }
          return globalThis.affineIPC(cmd,args)
        },sourceHash:()=>hash(readFileSync(join(corpus,Object.keys(files)[0])))})
    }
    return {answer:turns.at(-1).answer,calls,cipher,elapsed,turns,restarts,owner,grant,grants,browser}
  }finally{
    delete globalThis.affineIPC
    await stop()
    rmSync(base,{recursive:true,force:true})
  }
}

// Independent exact baseline: fit two different integer points, then
// check every returned row by cross multiplication. The same relation
// can also be computed conventionally from the same sufficient moments.
function reference(rows){
  const [[x,y],...rest]=rows.map(r=>r.map(BigInt)),[u,v]=rest.find(r=>r[0]!==x)
  let a=v-y,d=u-x,b=d*y-a*x
  if(d<0n){a=-a;b=-b;d=-d}
  assert.ok(rows.every(([p,q])=>d*BigInt(q)===a*BigInt(p)+b))
  const gcd=(x,y)=>{while(y)[x,y]=[y,x%y];return x<0n?-x:x}
  const divisor=gcd(gcd(a,b),d)
  return [a,b,d].map(n=>String(n/divisor))
}

function ordinaryMoments(observation){
  const [n,sx,sy,sxx,sxy,syy]=observation.moments.map(BigInt)
  const d=n*sxx-sx*sx,c=n*sxy-sx*sy,e=n*syy-sy*sy
  assert.ok(d>0n&&d*e===c*c)
  const [a,b,denominator]=[n*c,d*sy-c*sx,n*d]
  const gcd=(x,y)=>{while(y)[x,y]=[y,x%y];return x<0n?-x:x}
  const divisor=gcd(gcd(a,b),denominator)
  return [a,b,denominator].map(x=>String(x/divisor))
}

test('acquires an exact reusable operation from a real local inventory without a model; conventional exact fit ties',
  {skip:!native,timeout:90000},async t=>{
    const files=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py','data_program.py']
    const rows=files.map(name=>{
      const source=readFileSync(join(root,'apps/desktop/scripts',name))
      let bits=0
      for(const octet of source){assert.ok(octet>=0&&octet<256);bits+=8}
      return [name,source.length,bits]
    })
    const inventory={'sizes.csv':'Module,Bytes,Bits\n'+rows.map(r=>r.join(',')).join('\n')+'\n'}
    const acquired=await run(inventory,'Find the exact linear relationship between Bytes and Bits. Evaluate at 17, 41.')
    const actual=acquired.answer.data?.verification?.affine
    assert.ok(actual,acquired.answer.content+' '+JSON.stringify(acquired.calls))
    assert.equal(actual.population,String(rows.length));assert.deepEqual(actual.coefficients,['8','0','1'])
    assert.match(acquired.answer.content,/136/);assert.match(acquired.answer.content,/328/)
    assert.match(acquired.answer.content,/Verified on all 5 rows/u)
    assert.equal(acquired.answer.data.investigation.steps.length,2)
    assert.equal(acquired.answer.data.verification.operations,2)
    assert.equal(acquired.calls.filter(c=>c.op==='query'&&c.cached===false).length,2)
    assert.equal(acquired.calls.filter(c=>c.op==='affine').length,1)
    assert.deepEqual(Object.keys(acquired.cipher[0]).sort(),['evaluate','moments'])
    // A separate cold, ordinary app execution consumes the actual raw
    // pairs from the same immutable table. It receives no learned row
    // answers or formula; fitting and full-row checking use BigInt.
    const direct=await run(inventory,'SELECT "Bytes", "Bits" FROM t0 ORDER BY "Bytes"')
    assert.ok(direct.answer.data?.complete,direct.answer.content)
    assert.equal(direct.answer.data.rows.length,rows.length)
    assert.deepEqual(actual.coefficients,reference(direct.answer.data.rows))
    assert.equal(direct.calls.filter(c=>c.op==='affine').length,0)
    const modelIndependent=reference(rows.map(r=>r.slice(1)))
    assert.deepEqual(actual.coefficients,modelIndependent)
    assert.deepEqual(actual.coefficients,ordinaryMoments(acquired.cipher[0]))
    assert.deepEqual(actual.coefficients,['8','0','1'],'a known unit conversion also ties')
    const report=arm=>({queryCount:arm.calls.filter(c=>c.op==='query'&&c.cached===false).length,
      rowBytes:arm.calls.filter(c=>c.op==='query').reduce((n,c)=>n+c.bytes,0),elapsedMs:Math.round(arm.elapsed),
      nativeQueryMs:arm.calls.filter(c=>c.op==='query').reduce((n,c)=>n+(c.nativeMs??0),0),
      grantChecks:arm.calls.filter(c=>c.op==='list').length,
      grantCheckMs:Math.round(arm.calls.filter(c=>c.op==='list').reduce((n,c)=>n+c.ms,0)),
      engineTransportMs:Math.round(arm.calls.find(c=>c.op==='affine')?.ms??0)})
    t.diagnostic(JSON.stringify({acquired:report(acquired),direct:report(direct),sameExactLaw:true,
      evaluationsBothRequireNoAdditionalRead:2,modelCalls:0}))
  })

test('a later explicit model-free evaluation reuses the verified law, and restored or forged histories require full rechecking',
  {skip:!native,timeout:90000},async t=>{
    const files={'table.csv':'X,Y\n-2,-1\n1,1\n4,3\n7,5\n'}
    const acquire='Find the exact linear relationship between X and Y',next='Evaluate the learned relationship at 8, -5'
    const fresh=await run(files,[acquire,next,'Evaluate the learned relationship at 11'])
    assert.equal(fresh.turns[0].answer.data?.verification?.affine?.reused,undefined,fresh.turns[0].answer.content)
    for(const [i,turn] of fresh.turns.slice(1).entries()){
      assert.equal(turn.answer.data?.verification?.affine?.reused,true,turn.answer.content+' '+JSON.stringify(turn.calls))
      assert.equal(turn.answer.data.verification.operations,0)
      assert.equal(turn.calls.filter(c=>['inspect','query'].includes(c.op)).length,0)
      assert.equal(turn.calls.filter(c=>c.op==='affine').length,1)
      assert.equal(turn.calls.filter(c=>c.op==='list').length,2)
      assert.match(turn.answer.content,i===0?/17\/3/u:/23\/3/u)
    }
    const restore=await run(files,[acquire,next],'en',{restore:true})
    assert.deepEqual(restore.answer.data?.verification?.affine?.coefficients,['2','1','3'],restore.answer.content)
    assert.equal(restore.turns[1].calls.filter(c=>c.op==='query').length,2)
    assert.equal(restore.answer.data.verification.affine.reused,undefined)
    const optedOut=await run(files,[acquire,next],'en',{policy:'off'})
    assert.deepEqual(optedOut.answer.data?.verification?.affine?.coefficients,['2','1','3'],optedOut.answer.content)
    assert.equal(optedOut.turns[1].calls.filter(c=>c.op==='query').length,2)
    assert.equal(optedOut.answer.data.verification.affine.reused,undefined)
    const forge=await run(files,[acquire,next],'en',{forge:true})
    assert.ok(!forge.answer.data?.verification?.affine,forge.answer.content)
    assert.match(forge.answer.content,/could not be authenticated/u)
    assert.equal(forge.turns[1].calls.filter(c=>c.op==='query').length,2)
    const foreign=await run(files,[acquire,next],'en',{foreign:true})
    assert.match(foreign.answer.content,/no matching verified relationship/u)
    assert.equal(foreign.turns[1].calls.filter(c=>['query','affine'].includes(c.op)).length,0)
    const replaced=await run(files,[acquire,next],'en',{replaceQuestion:true})
    assert.match(replaced.answer.content,/no matching verified relationship/u)
    assert.equal(replaced.turns[1].calls.filter(c=>['query','affine'].includes(c.op)).length,0)
    const changed=await run(files,[acquire,next],'en',{changeAfter:true})
    assert.ok(!changed.answer.data?.verification?.affine)
    assert.match(changed.answer.content,/source changed/u)
    assert.equal(changed.turns[1].calls.filter(c=>c.op==='affine').length,0)
    const scoped=await run(files,['Sum Y where X > 0',acquire,acquire+' across all rows'])
    assert.match(scoped.turns[1].answer.content,/previous analysis may be restricted/u)
    assert.deepEqual(scoped.answer.data?.verification?.affine?.coefficients,['2','1','3'],scoped.answer.content)
    t.diagnostic(JSON.stringify({nativeChecksForAcquisition:2,nativeQueriesForTwoReuses:0,
      reuse: fresh.turns.slice(1).map(turn=>({grantChecks:turn.calls.filter(c=>c.op==='list').length,
        grantCheckMs:Math.round(turn.calls.filter(c=>c.op==='list').reduce((n,c)=>n+c.ms,0)),
        coreTransportMs:Math.round(turn.calls.find(c=>c.op==='affine').ms)})),
      reverifiedOnLostRenderer:2,forgedReceiptRejected:true,foreignHistoryRejected:true,changedSourceRejected:true,modelCalls:0}))
  })

test('fractional coefficients and independent full-row rejection, changed grants, nulls and unsupported integer precision',
  {skip:!native,timeout:120000},async t=>{
    const good={'table.csv':'X,Y\n-2,-1\n1,1\n4,3\n7,5\n'}
    const question='Find the exact linear relationship between X and Y'
    const exact=await run(good,'מצא את הקשר הליניארי המדויק בין X לבין Y. חשב עבור 5, -2.','he')
    assert.deepEqual(exact.answer.data?.verification?.affine?.coefficients,['2','1','3'],exact.answer.content+' '+JSON.stringify(exact.calls))
    assert.match(exact.answer.content,/11\/3/u)
    assert.equal(exact.answer.data.verification.operations,2)
    const first=900719925474099300n,largeRows=[first,first+3n,first+6n]
    const large=await run({'large.csv':'X,Y\n'+largeRows.map(x=>`${x},${2n*x+17n}`).join('\n')+'\n'},
      question+'. Evaluate at '+String(first+99n))
    assert.deepEqual(large.answer.data?.verification?.affine?.coefficients,['2','17','1'],large.answer.content)
    assert.match(large.answer.content,new RegExp(String(2n*(first+99n)+17n),'u'))
    assert.deepEqual(large.answer.data.verification.affine.coefficients,ordinaryMoments(large.cipher[0]))
    const sqliteDir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-affine-sqlite-'))),sqlite=join(sqliteDir,'table.sqlite')
    t.after(()=>rmSync(sqliteDir,{recursive:true,force:true}))
    execFileSync('python3',['-c',`import sqlite3,sys
db=sqlite3.connect(sys.argv[1])
db.execute('CREATE TABLE measurements (X DECIMAL(25,4), Y DECIMAL(25,4))')
db.executemany('INSERT INTO measurements VALUES (?,?)', [(1,2),(3,6),(5,10)])
db.commit();db.close()`,sqlite])
    const sqliteResult=await run({'table.sqlite':readFileSync(sqlite)},question)
    assert.match(sqliteResult.answer.content,/source may have rounded decimal values/u)
    assert.equal(sqliteResult.calls.filter(c=>['query','affine'].includes(c.op)).length,0)
    const cases=[
      [{...good,'table.csv':good['table.csv']+'4,99\n'}, {},'inconsistent'],
      [{...good,'table.csv':good['table.csv']+'8,\n'}, {},'missing'],
      [{'table.csv':'X,Y\n1,2\n1,2\n1,2\n'}, {},'underdetermined'],
      [{'table.csv':'X,Y\n1.2,2\n4.2,4\n7.2,8\n'}, {},'unsupported'],
      [{'table.csv':'X,Y\n9000000000000000000,1\n9000000000000000001,2\n9000000000000000002,3\n'}, {},'precision'],
      [{'table.csv':'X,Y\n4000000000000000000,1\n4000000000000000001,2\n4000000000000000002,3\n4000000000000000003,4\n'}, {},'core precision'],
      [good,{tamper:true},'independent check'],
      [good,{mutate:true},'changed source'],
      [{...good,'other.csv':'X,Y\n2,4\n3,5\n4,6\n'}, {},'multiple sources']
    ]
    const observed=[]
    for(const [files,options,label] of cases){
      const runResult=await run(files,question,'en',options)
      const {answer,calls}=runResult
      assert.ok(!answer.data?.verification?.affine,`${label}: ${answer.content}`)
      assert.doesNotMatch(answer.content,/Verified on all/u,label)
      if(label==='independent check')assert.match(answer.content,/did not pass the independent full-table check/u)
      if(label==='inconsistent')assert.match(answer.content,/do not all satisfy/u)
      if(label==='missing')assert.match(answer.content,/missing input or output/u)
      if(label==='multiple sources')assert.match(answer.content,/Select one complete table/u)
      if(label==='unsupported')assert.match(answer.content,/not integers/u)
      if(label==='precision'||label==='core precision')assert.match(answer.content,/precision/u)
      if(label==='core precision')assert.ok(calls.some(c=>c.op==='affine'&&c.status==='overflow'))
      if(label==='changed source')assert.match(answer.content,/changed/u)
      observed.push({label,queries:calls.filter(c=>c.op==='query').length,response:answer.content})
    }
    t.diagnostic(JSON.stringify(observed))
  })

// Independent conventional interpolation: Lagrange basis from three
// distinct pairs, then cross-multiply every observed population row.
function referencePolynomial(rows){
  const points=[]
  for(const row of rows.map(r=>r.map(BigInt))){
    if(!points.some(p=>p[0]===row[0]))points.push(row)
    if(points.length===3)break
  }
  assert.equal(points.length,3)
  const gcd=(x,y)=>{while(y)[x,y]=[y,x%y];return x<0n?-x:x}
  let terms=[0n,0n,0n],d=1n
  for(const [x,y] of points){
    const [[u],[v]]=points.filter(([p])=>p!==x)
    const divisor=(x-u)*(x-v),basis=[y,-y*(u+v),y*u*v]
    terms=terms.map((n,i)=>n*divisor+basis[i]*d);d*=divisor
  }
  if(d<0n){terms=terms.map(n=>-n);d=-d}
  const divisor=terms.reduce(gcd,d),[a,b,c,q]=[...terms,d].map(n=>n/divisor)
  assert.ok(rows.every(([x,y])=>((a*BigInt(x)+b)*BigInt(x)+c)===q*BigInt(y)))
  return [a,b,c,q].map(String)
}
const discovery='Find the exact mathematical relationship between X and Y'
const tableFor=rows=>({'observations.csv':'X,Y\n'+rows.map(row=>row.join(',')).join('\n')+'\n'})

test('discovers the simplest exact polynomial on the normal local data path and agrees with conventional interpolation',
  {skip:!native,timeout:120000},async t=>{
    assert.deepEqual(affineRequest(discovery+'. Evaluate at 1, -2.'),{fields:['X','Y'],arguments:['1','-2'],valid:true,discover:true})
    const rows=[-3,0,3,6,9,12,15,18,21].map(x=>[x,1+x*x/9])
    const input=tableFor(rows),a=await run(input,[discovery+'. Evaluate at 1, -2.','Evaluate the learned relationship at 2, -1'])
    const learned=a.turns[0].answer.data?.verification?.polynomial
    assert.ok(learned,a.turns[0].answer.content+' '+JSON.stringify(a.calls))
    assert.equal(learned.degree,2);assert.deepEqual(learned.coefficients,['1','0','9','9'])
    assert.equal(learned.population,'9');assert.equal(learned.distinctInputs,'9')
    assert.match(a.turns[0].answer.content,/10\/9/);assert.match(a.turns[0].answer.content,/13\/9/)
    assert.match(a.turns[0].answer.content,/constant, linear and quadratic/)
    const reuse=a.turns[1].answer.data
    assert.equal(reuse?.verification?.polynomial?.reused,true,a.turns[1].answer.content)
    assert.deepEqual(reuse.rows,[['2','13/9'],['-1','10/9']])
    assert.equal(a.turns[1].calls.filter(c=>['query','inspect'].includes(c.op)).length,0)
    assert.equal(a.turns[1].calls.filter(c=>c.op==='list').length,2)
    const baseline=await run(input,'SELECT "X", "Y" FROM t0 ORDER BY "X"')
    assert.deepEqual(learned.coefficients,referencePolynomial(baseline.answer.data.rows))
    assert.deepEqual(learned.coefficients,referencePolynomial(rows))
    let interpolationMs=0
    const sameInfo=await run(input,['SELECT CAST("X" AS HUGEINT) AS v1, min(CAST("Y" AS HUGEINT)) AS v2 FROM t0 WHERE "X" = CAST("X" AS HUGEINT) AND "Y" = CAST("Y" AS HUGEINT) GROUP BY CAST("X" AS HUGEINT) ORDER BY CAST("X" AS HUGEINT) LIMIT 4',
      turns=>{
        const before=performance.now(),[a,b,c,d]=referencePolynomial(turns[0].answer.data.rows).map(n=>`CAST('${n}' AS HUGEINT)`)
        interpolationMs=performance.now()-before
        const x='CAST("X" AS HUGEINT)',y='CAST("Y" AS HUGEINT)',integral=`"X" = ${x} AND "Y" = ${y}`
        return `SELECT count(*) AS v1, count(*) FILTER (WHERE ${integral}) AS v2, count(*) FILTER (WHERE ${integral} AND ${d} * ${y} = (${a} * ${x} + ${b}) * ${x} + ${c}) AS v3, count(DISTINCT ${x}) AS v4 FROM t0`
      }])
    assert.deepEqual(referencePolynomial(sameInfo.turns[0].answer.data.rows),learned.coefficients)
    assert.deepEqual(sameInfo.answer.data.rows,[['9','9','9','9']])
    const report=calls=>({queries:calls.filter(c=>c.op==='query').length,
      rowBytes:calls.filter(c=>c.op==='query').reduce((n,c)=>n+c.bytes,0),
      nativeMs:calls.filter(c=>c.op==='query').reduce((n,c)=>n+(c.nativeMs??0),0),
      totalTransportMs:Math.round(calls.reduce((n,c)=>n+c.ms,0)),grantChecks:calls.filter(c=>c.op==='list').length})
    t.diagnostic(JSON.stringify({discovery:report(a.turns[0].calls),reuse:report(a.turns[1].calls),
      direct:report(baseline.calls),sameInfo:report(sameInfo.calls),sameExactRule:true,interpolationMs,modelCalls:0}))
  })

test('constant, rational affine, negative quadratic and large exact holdouts select the minimum degree independently',
  {skip:!native,timeout:120000},async()=>{
    const cases=[
      {rows:[[-4,7],[0,7],[7,7],[9,7],[9,7]],coefficients:['0','0','7','1'],degree:0,args:'-3, 100',expected:['7','7']},
      {rows:[[-3,5],[1,-1],[3,-4],[7,-10],[9,-13]],coefficients:['0','-3','1','2'],degree:1,args:'12, -8',expected:['-35/2','25/2']},
      {rows:[[-3,-2],[0,-1],[3,-2],[6,-5],[9,-10]],coefficients:['-1','0','-9','9'],degree:2,args:'1, -2',expected:['-10/9','-13/9']},
      {rows:[0n,1n,2n,3n,4n].map(n=>{const x=9007199254740993n+n;return [x,2n*x+17n]}),coefficients:['0','2','17','1'],degree:1,args:'9007199254741008, -2',expected:['18014398509482033','13']},
    ]
    for(const [i,fixture] of cases.entries()){
      const he=i===2
      const request=he?`מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור ${fixture.args}.`:
        `${discovery}. Evaluate at ${fixture.args}.`
      const a=await run(tableFor(fixture.rows),[request,he?`חשב את הקשר שנלמד עבור ${fixture.args}`:`Evaluate the learned relationship at ${fixture.args}`],he?'he':'en')
      const relation=a.turns[0].answer.data?.verification?.polynomial
      assert.ok(relation,a.turns[0].answer.content+' '+JSON.stringify(a.calls))
      assert.deepEqual(relation.coefficients,fixture.coefficients)
      assert.deepEqual(relation.coefficients,referencePolynomial(fixture.rows))
      assert.equal(relation.degree,fixture.degree)
      assert.deepEqual(a.answer.data?.rows.map(row=>row[1]),fixture.expected,a.answer.content)
      assert.equal(a.answer.data?.verification?.polynomial?.reused,true)
      assert.equal(a.turns[1].calls.filter(c=>['query','inspect'].includes(c.op)).length,0)
    }
  })

test('generic discovery refuses incomplete, contradictory, unsupported or tampered input and rechecks current authorization',
  {skip:!native,timeout:120000},async()=>{
    const rows=[[-3,2],[0,1],[3,2],[6,5],[9,10]],file=tableFor(rows),next='Evaluate the learned relationship at 1'
    const bad=[
      {rows:[[0,0],[1,1],[2,4],[2,4]],reason:/four distinct/u,queries:1},
      {rows:[[0,0],[1,1],[2,8],[3,27],[4,64]],reason:/constant, linear or quadratic/u,queries:1},
      {rows:[...rows,[12,18]],reason:/independent full-table check/u,queries:2},
      {rows:[...rows,[9,11]],reason:/independent full-table check/u,queries:2},
      {rows:[...rows,[12,'17.5']],reason:/non-integers/u,queries:2},
      {rows:[...rows,[12,'']],reason:/missing values/u,queries:2},
    ]
    for(const fixture of bad){
      const a=await run(tableFor(fixture.rows),discovery)
      assert.ok(!a.answer.data?.verification?.polynomial,a.answer.content)
      assert.match(a.answer.content,fixture.reason,JSON.stringify(a.calls))
      assert.equal(a.calls.filter(c=>c.op==='query').length,fixture.queries)
    }
    const altered=await run(file,discovery,'en',{tamper:true})
    assert.ok(!altered.answer.data?.verification?.polynomial)
    assert.match(altered.answer.content,/independent full-table check/u)
    const changed=await run(file,discovery,'en',{mutate:true})
    assert.ok(!changed.answer.data?.verification?.polynomial)
    assert.match(changed.answer.content,/source changed/u)
    const tooLarge=await run(file,`${discovery}. Evaluate at 170141183460469231731687303715884105727`)
    assert.ok(!tooLarge.answer.data?.verification?.polynomial)
    assert.match(tooLarge.answer.content,/exact integer precision/u)
    for(const option of [{restore:true},{policy:'off'}]){
      const a=await run(file,[discovery,next],'en',option)
      assert.equal(a.answer.data?.verification?.polynomial?.reused,undefined,a.answer.content)
      assert.deepEqual(a.answer.data?.verification?.polynomial?.coefficients,['1','0','9','9'])
      assert.equal(a.turns[1].calls.filter(c=>c.op==='query').length,2)
    }
    for(const [options,reason] of [[{forge:true},/could not be authenticated/u],[{foreign:true},/no matching verified relationship/u],
      [{changeAfter:true},/source changed/u],[{replaceQuestion:true},/no matching verified relationship/u]]){
      const a=await run(file,[discovery,next],'en',options)
      assert.ok(!a.answer.data?.verification?.polynomial,a.answer.content)
      assert.match(a.answer.content,reason)
    }
    const scoped=await run(file,['Sum Y where X > 0',discovery,discovery+' across all rows'])
    assert.match(scoped.turns[1].answer.content,/previous analysis may be restricted/u)
    assert.deepEqual(scoped.answer.data?.verification?.polynomial?.coefficients,['1','0','9','9'])
  })

// Independent integer kernel: signed maximal minors of the three observation
// equations [x,1,-xy,-y]. No cross-ratio learner or target formula is used.
function referenceProjective(rows){
  const selected=[]
  for(const row of rows.map(r=>r.map(BigInt))){
    if(!selected.some(p=>p[0]===row[0]))selected.push(row)
    if(selected.length===3)break
  }
  assert.equal(selected.length,3)
  const matrix=selected.map(([x,y])=>[x,1n,-x*y,-y])
  const determinant=([[a,b,c],[d,e,f],[g,h,i]])=>a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g)
  let coefficients=Array.from({length:4},(_,j)=>(j%2?-1n:1n)*determinant(matrix.map(row=>row.filter((_,k)=>k!==j))))
  const gcd=(x,y)=>{while(y)[x,y]=[y,x%y];return x<0n?-x:x}
  const divisor=coefficients.reduce(gcd,0n)
  assert.notEqual(divisor,0n)
  if(coefficients.find(x=>x!==0n)<0n)coefficients=coefficients.map(x=>-x)
  const [a,b,c,d]=coefficients.map(x=>x/divisor)
  assert.ok(c!==0n&&a*d!==b*c)
  assert.ok(rows.every(([x,y])=>c*BigInt(x)+d!==0n&&BigInt(y)*(c*BigInt(x)+d)===a*BigInt(x)+b))
  return [a,b,c,d].map(String)
}

test('generic discovery acquires reciprocal and shifted linear-fractional laws, exact pole-aware values and native restart reuse',
  {skip:!native,timeout:120000},async t=>{
    const rows=[[1,12],[2,6],[3,4],[4,3],[6,2],[12,1],[6,2]],file=tableFor(rows)
    const initial=discovery+'. Evaluate at 5, -5, 0, 100',next='Evaluate the learned relationship at 7, 0, -5'
    const result=await run(file,[initial,next])
    const first=result.turns[0].answer.data,learned=verifiedProjective(first,result.owner,result.grant.id)
    assert.ok(learned,result.turns[0].answer.content+' '+JSON.stringify(result.calls))
    assert.deepEqual(learned.coefficients,referenceProjective(rows))
    assert.deepEqual(learned.coefficients,['0','12','1','0'])
    assert.equal(learned.population,'7');assert.equal(learned.distinctInputs,'6')
    assert.deepEqual(learned.anchors,[['1','12'],['2','6'],['3','4'],['4','3']])
    assert.deepEqual(learned.values,[['12','5'],['-12','5'],null,['3','25']])
    assert.deepEqual(first.rows,[['7','7','7','7','6']]);assert.equal(first.verification.operations,2)
    assert.deepEqual(result.turns[0].calls.filter(c=>['polynomial','projective'].includes(c.op)).map(c=>[c.op,c.status]),
      [['polynomial','inconsistent'],['projective','learned']])
    assert.equal(result.turns[0].calls.filter(c=>c.op==='query').length,2)
    assert.deepEqual(result.cipher[0],result.cipher[1]);assert.deepEqual(Object.keys(result.cipher[1]).sort(),['anchors','evaluate'])
    assert.match(result.turns[0].answer.content,/undefined \(zero denominator\)/u)
    assert.match(result.turns[0].answer.content,/only been verified on the source rows/u)
    const reused=verifiedProjective(result.answer.data,result.owner,result.grant.id)
    assert.equal(reused?.reused,true,result.answer.content)
    assert.deepEqual(result.answer.data.rows,[['7','12/7'],['0',null],['-5','-12/5']])
    assert.equal(result.turns[1].calls.filter(c=>['query','inspect'].includes(c.op)).length,0)
    assert.equal(result.turns[1].calls.filter(c=>c.op==='list').length,2)
    assert.deepEqual(result.turns[1].calls.filter(c=>['polynomial','projective'].includes(c.op)).map(c=>c.op),['projective'])
    const restored=await run(file,[initial,next],'en',{restart:true})
    assert.equal(restored.restarts.length,1)
    const after=verifiedProjective(restored.answer.data,restored.owner,restored.grant.id)
    assert.ok(after,restored.answer.content+' '+JSON.stringify(restored.calls))
    assert.equal(after.reused,undefined);assert.deepEqual(after.coefficients,learned.coefficients)
    assert.deepEqual(after.values,[['12','7'],null,['-12','5']]);assert.equal(restored.turns[1].calls.filter(c=>c.op==='query').length,2)
    const off=await run(file,[initial,next],'en',{policy:'off'})
    assert.equal(verifiedProjective(off.answer.data,off.owner)?.reused,undefined)
    assert.equal(off.turns[1].calls.filter(c=>c.op==='query').length,2)
    assert.deepEqual(verifiedProjective(off.answer.data,off.owner)?.values,after.values)
    const shifted=[[4,2],[6,3],[7,4],[8,6],[9,12]],he=await run(tableFor(shifted),
      ['מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור 5, 10, 11.', 'חשב את הקשר שנלמד עבור 3, 10, 12'],'he')
    assert.deepEqual(verifiedProjective(he.turns[0].answer.data,he.owner)?.coefficients,referenceProjective(shifted))
    assert.deepEqual(he.answer.data.rows,[['3','12/7'],['10',null],['12','-6']])
    assert.match(he.answer.content,/לא מוגדר \(מכנה אפס\)/u)
    const copy=readableAnswer([], {...result.answer,content:'Forged saved prose'},'en',result.owner)
    assert.match(copy,/12\/7/u);assert.match(copy,/undefined \(zero denominator\)/u);assert.doesNotMatch(copy,/Forged saved prose/u)
    assert.match(readableAnswer([],result.answer,'en','foreign-owner'),/evidence is unavailable/u)
    t.diagnostic(JSON.stringify({acquisition:result.turns[0].calls,liveReuse:result.turns[1].calls,
      restored:restored.turns[1].calls,source:rows,coefficients:learned.coefficients,reopened:restored.restarts[0].checkpoint.binding,modelCalls:0}))
  })

test('projective discovery withholds source poles, mismatches, noninteger values, forged proof and lost authority',
  {skip:!native,timeout:180000},async t=>{
    const rows=[[1,12],[2,6],[3,4],[4,3],[6,2],[12,1]],file=tableFor(rows),next='Evaluate the learned relationship at 0, 5'
    const cases=[
      {rows:[[4,2],[6,3],[7,4],[8,6],[10,99]],reason:/zero denominator/u,queries:2},
      {rows:[...rows,[24,99]],reason:/independent full-table check/u,queries:2},
      {rows:[...rows,[6,99]],reason:/independent full-table check/u,queries:2},
      {rows:[...rows,[24,'1.5']],reason:/non-integers/u,queries:2},
      {rows:[...rows,[24,'']],reason:/missing values/u,queries:2},
      {rows:[[0,0],[1,1],[2,8],[3,27]],reason:/constant, linear or quadratic/u,queries:1},
      {rows:[[1,12],[2,6],[3,4],[4,4]],reason:/linear-fractional/u,queries:1},
      {rows:[[1,12],[2,6],[3,4],[3,4]],reason:/four distinct/u,queries:1}
    ]
    for(const fixture of cases){
      const rejected=await run(tableFor(fixture.rows),discovery)
      assert.ok(!rejected.answer.data?.verification?.projective,rejected.answer.content)
      assert.match(rejected.answer.content,fixture.reason,JSON.stringify(rejected.calls))
      assert.equal(rejected.calls.filter(c=>c.op==='query').length,fixture.queries)
    }
    const shifted=await run(tableFor([[4,2],[6,3],[7,4],[8,6],[9,12]]),discovery+'. Evaluate at -170141183460469231731687303715884105728')
    assert.ok(!shifted.answer.data?.verification?.projective);assert.match(shifted.answer.content,/integer precision/u)
    for(const alter of [r=>{r.coefficients[1]='13'},r=>{r.values[0]=['1','1']},r=>{r.values[1]=null}]){
      const tampered=await run(file,discovery+'. Evaluate at 0, 5','en',{tamperProjective:alter})
      assert.ok(!tampered.answer.data?.verification?.projective);assert.match(tampered.answer.content,/consistency checks/u)
    }
    for(const alter of [r=>{r.coefficients[1]='13'},r=>{r.owner='other'},r=>{r.source='other'},r=>{r.acquiredTurn='other'},
      r=>{r.anchors[3][1]='99'},r=>{r.arguments=['0']},(r,d)=>{d.investigation.steps[1].rows[0][2]='5'}]){
      const forged=await run(file,[discovery,next],'en',{restore:true,forgeProjective:alter})
      assert.ok(!forged.answer.data?.verification?.projective,forged.answer.content)
      assert.match(forged.answer.content,/no matching verified relationship/u)
      assert.equal(forged.turns[1].calls.filter(c=>['projective','query'].includes(c.op)).length,0)
    }
    const restored=await run(file,[discovery,next],'en',{restart:true,revoke:true})
    assert.ok(!restored.answer.data?.verification?.projective);assert.match(restored.answer.content,/Access expired/u)
    const modified=await run(file,[discovery,next],'en',{changeAfter:true})
    assert.ok(!modified.answer.data?.verification?.projective);assert.match(modified.answer.content,/source changed/u)
    const detached=await run(file,[discovery,next],'en',{detach:true})
    assert.ok(!detached.answer.data?.verification?.projective);assert.match(detached.answer.content,/unchanged original local table/u)
    assert.deepEqual(detached.turns[1].calls,[])
    assert.equal(requestKind([{role:'user',content:discovery,datasets:[detached.grant]},detached.turns[0].answer,{role:'user',content:next}]),'data')
    assert.notEqual(requestKind([{role:'user',content:next}]),'data')
    assert.equal(affineEvaluation('Evaluate 12 divided by 5'),undefined)
    const phony=structuredClone(detached.turns[0].answer.data);phony.verification.projective.coefficients[1]='999'
    assert.match(projectiveWarning(phony,'en',detached.owner),/evidence is unavailable/u)
    assert.match(readableAnswer([],{data:phony,content:'Forged claim'},'en',detached.owner),/evidence is unavailable/u)
    t.diagnostic(JSON.stringify({cases:cases.map(v=>v.reason.source),nativeRevoke:restored.answer.content,
      changed:modified.answer.content,detached:detached.answer.content,modelCalls:0}))
  })

test('projective all-row verification fails closed at actual native HUGEINT overflow',
  {skip:!native,timeout:60000},async()=>{
    const temp=realpathSync(mkdtempSync(join(tmpdir(),'souldex-projective-huge-'))),path=join(temp,'overflow.duckdb')
    try{
      execFileSync('/opt/homebrew/bin/python3.11',['-IBS','-c',`import sys
sys.path.append(sys.argv[1]);import duckdb
db=duckdb.connect(sys.argv[2]); db.execute("CREATE TABLE observations(X HUGEINT, Y HUGEINT)")
db.execute("INSERT INTO observations VALUES (1,12),(2,6),(3,4),(4,3),(100000000000000000000,100000000000000000000)")
db.close()`,join(root,'.private/data-1'),path],{timeout:10000})
      const a=await run({'overflow.duckdb':readFileSync(path)},discovery)
      assert.ok(a.calls.find(c=>c.op==='inspect').catalog.tables[0].columns.every(c=>c.type==='HUGEINT'))
      assert.ok(a.calls.some(c=>c.op==='projective'&&c.status==='learned'),JSON.stringify(a.calls))
      assert.ok(a.calls.some(c=>c.op==='query'&&c.error==='data_types'),JSON.stringify(a.calls))
      assert.ok(!a.answer.data?.verification?.projective);assert.match(a.answer.content,/integer precision/u)
    }finally{rmSync(temp,{recursive:true,force:true})}
  })

test('authored rational affine and polynomial evaluations retain exact typed evidence and old integer continuity',
  {skip:!native,timeout:120000},async t=>{
    const files=tableFor([[1,2],[4,3],[7,4],[10,5]])
    const linear='Find the exact linear relationship between X and Y'
    const questions=[linear+'. Evaluate at 1/2, -3/5, 0',
      'Evaluate the learned relationship at 2/4, 6/-10, 4/2, 0/5',
      'Evaluate the learned relationship at 8, -2','Evaluate the learned relationship at 7/2, -3/5']
    const a=await run(files,questions,'en',{restartAt:3})
    const [one,two,oldInt,restored]=a.turns.map(turn=>turn.answer)
    const first=verifiedFractionalLaw(one.data,a.owner,a.grant.id)
    assert.ok(first,one.content+' '+JSON.stringify(a.calls));assert.deepEqual(first.coefficients,['1','5','3'])
    assert.deepEqual(first.evaluation.arguments,['1/2','-3/5','0'])
    assert.deepEqual(first.evaluation.values,[['11','6'],['22','15'],['5','3']])
    assert.deepEqual(a.cipher[0].evaluate,[['1','2'],['-3','5'],'0'])
    assert.equal(a.turns[0].calls.filter(c=>c.op==='query').length,2)
    const live=verifiedFractionalLaw(two.data,a.owner);assert.equal(live?.reused,true)
    assert.deepEqual(two.data.rows,[['1/2','11/6'],['-3/5','22/15'],['2','7/3'],['0','5/3']])
    assert.deepEqual(a.cipher[1].evaluate,[['1','2'],['-3','5'],'2','0'])
    assert.deepEqual(a.turns[1].calls.map(c=>c.op),['list','affine','list'])
    assert.equal(oldInt.data.verification.affine.evaluation,undefined)
    assert.deepEqual(oldInt.data.rows,[['8','13/3'],['-2','1']]);assert.equal(oldInt.data.verification.affine.reused,true)
    assert.equal(a.restarts.length,1)
    const after=verifiedFractionalLaw(restored.data,a.owner,a.grant.id)
    assert.ok(after,restored.content);assert.equal(after.reused,undefined)
    assert.deepEqual(after.evaluation.values,[['17','6'],['22','15']]);assert.equal(a.turns[3].calls.filter(c=>c.op==='query').length,2)
    const historical=await run(files,[linear+'. Evaluate at 5',questions[1]],'en',{restart:true})
    assert.equal(historical.turns[0].answer.data.verification.affine.evaluation,undefined)
    assert.deepEqual(verifiedFractionalLaw(historical.answer.data,historical.owner)?.evaluation.values,live.evaluation.values)
    assert.equal(historical.turns[1].calls.filter(c=>c.op==='query').length,2)
    const qrows=[[-3,2],[0,1],[3,2],[6,5],[9,10]]
    const he=await run(tableFor(qrows),['מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור 1/2, -3/5, 0.',
      'חשב את הקשר שנלמד עבור -5/2, 2/3, 0'],'he',{restart:true})
    const h1=verifiedFractionalLaw(he.turns[0].answer.data,he.owner),h2=verifiedFractionalLaw(he.answer.data,he.owner)
    assert.ok(h1&&h2,he.answer.content+' '+JSON.stringify(he.calls))
    assert.deepEqual(h1.coefficients,referencePolynomial(qrows));assert.equal(h1.degree,2)
    assert.deepEqual(h1.evaluation.values,[['37','36'],['26','25'],['1','1']])
    assert.deepEqual(h2.evaluation.values,[['61','36'],['85','81'],['1','1']])
    assert.deepEqual(fractionalLawTable(h2,'he').rows,[['-5/2','61/36'],['2/3','85/81'],['0','1']])
    const copy=readableAnswer([], {...he.answer,content:'FORGED FRACTION 999'},'he',he.owner)
    assert.ok(copy.includes('X = -5/2 → Y = **61/36**'));assert.doesNotMatch(copy,/FORGED FRACTION/u)
    assert.match(readableAnswer([],he.answer,'en','foreign-owner'),/evidence is unavailable/u)
    const constant=await run(tableFor([[1,7],[2,7],[3,7],[4,7]]),discovery+'. Evaluate at 1/170141183460469231731687303715884105727')
    assert.deepEqual(verifiedFractionalLaw(constant.answer.data,constant.owner)?.evaluation.values,[['7','1']],constant.answer.content)
    t.diagnostic(JSON.stringify({affine:first.evaluation,live:live.evaluation,restored:after.evaluation,
      polynomial:h2.evaluation,affineRestart:a.restarts[0].checkpoint.binding,polynomialRestart:he.restarts[0].checkpoint.binding,modelCalls:0}))
  })

test('authored projective rational inputs normalize exactly, detect noninteger poles and preserve historical integer receipts',
  {skip:!native,timeout:90000},async t=>{
    const rows=[[-1,-9],[0,-15],[1,-45],[2,45],[3,15],[4,9],[6,5],[4,9]],files=tableFor(rows)
    const q1=discovery+'. Evaluate at 1/2, -3/5, 3/2, 0',q2='Evaluate the learned relationship at 2/4, -6/-10, 7/2, 3/2'
    const outcome=await run(files,[q1,q2]),first=verifiedProjective(outcome.turns[0].answer.data,outcome.owner)
    assert.ok(first,outcome.turns[0].answer.content+' '+JSON.stringify(outcome.calls))
    assert.deepEqual(first.coefficients,referenceProjective(rows));assert.deepEqual(first.coefficients,['0','45','2','-3'])
    assert.deepEqual(first.values,[['-45','2'],['-75','7'],null,['-15','1']])
    assert.deepEqual(outcome.cipher[1].evaluate,[['1','2'],['-3','5'],['3','2'],'0'])
    const live=verifiedProjective(outcome.answer.data,outcome.owner);assert.equal(live?.reused,true)
    assert.deepEqual(live.arguments,['1/2','3/5','7/2','3/2']);assert.deepEqual(live.values,[['-45','2'],['-25','1'],['45','4'],null])
    assert.deepEqual(outcome.answer.data.rows,[['1/2','-45/2'],['3/5','-25'],['7/2','45/4'],['3/2',null]])
    assert.deepEqual(outcome.turns[1].calls.map(c=>c.op),['list','projective','list'])
    const restored=await run(files,[discovery+'. Evaluate at 0, 1','Evaluate the learned relationship at 1/2, 3/2'],'en',{restart:true})
    assert.deepEqual(verifiedProjective(restored.turns[0].answer.data,restored.owner)?.arguments,['0','1'])
    const current=verifiedProjective(restored.answer.data,restored.owner);assert.ok(current,restored.answer.content)
    assert.deepEqual(current.values,[['-45','2'],null]);assert.equal(restored.turns[1].calls.filter(c=>c.op==='query').length,2)
    const copy=readableAnswer([],outcome.answer,'en',outcome.owner)
    assert.ok(copy.includes('X = 3/2 → Y = **undefined (zero denominator)**'))
    const revoked=await run(files,[q1,q2],'en',{restart:true,revoke:true})
    assert.ok(!revoked.answer.data?.verification?.projective);assert.match(revoked.answer.content,/Access expired/u)
    t.diagnostic(JSON.stringify({projective:first,warmValues:live.values,restored:current.values,revoked:revoked.answer.content,modelCalls:0}))
  })

test('rational evaluation refuses invalid input, forged fractional evidence and unsupported exact arithmetic',
  {skip:!native,timeout:150000},async()=>{
    const qrows=[[-3,2],[0,1],[3,2],[6,5],[9,10]],file=tableFor(qrows)
    const q=discovery+'. Evaluate at 1/2, -3/5',next='Evaluate the learned relationship at 2/3'
    for(const bad of ['1/0','1//2','1.5','1/-170141183460469231731687303715884105728']){
      const a=await run(file,[discovery,'Evaluate the learned relationship at '+bad])
      assert.match(a.answer.content,/exact integer or fractional input values/u)
      assert.ok(!a.answer.data?.verification?.polynomial)
      assert.equal(a.turns[1].calls.filter(c=>['polynomial','query','inspect'].includes(c.op)).length,0)
    }
    const overflow=await run(file,discovery+'. Evaluate at 1/170141183460469231731687303715884105727')
    assert.match(overflow.answer.content,/integer precision/u);assert.ok(!overflow.answer.data?.verification?.polynomial)
    assert.ok(overflow.calls.some(c=>c.op==='polynomial'&&c.status==='overflow'))
    for(const mutate of [r=>{r.values[0]=['999','1']},r=>{r.values[0]=['74','72']}]){
      const a=await run(file,q,'en',{tamperRational:mutate})
      assert.match(a.answer.content,/consistency checks/u);assert.ok(!a.answer.data?.verification?.polynomial)
    }
    for(const alter of [r=>{r.evaluation.owner='other'},r=>{r.evaluation.source='other'},r=>{r.evaluation.arguments[0]='2/4'},
      r=>{r.evaluation.values[0]=['999','1']},r=>{r.evaluation.observations.anchors[0][1]='999'},r=>{r.acquiredTurn='other'},
      (r,d)=>{d.investigation.steps[1].rows[0][1]='0'},r=>{delete r.evaluation}]){
      const a=await run(file,[q,next],'en',{restore:true,forgeFractional:alter})
      assert.match(a.answer.content,/no matching verified relationship/u);assert.equal(a.turns[1].calls.filter(c=>['query','polynomial'].includes(c.op)).length,0)
    }
    const a=await run(file,q),invalid=structuredClone(a.answer.data);invalid.verification.polynomial.evaluation.values[0]=['999','1']
    assert.match(fractionalLawWarning(invalid,'en',a.owner),/evidence is unavailable/u)
    assert.match(readableAnswer([],{...a.answer,data:invalid,content:'FORGED FRACTION 999'},'en',a.owner),/evidence is unavailable/u)
  })

test('actual offline composer displays and copies exact projective relationships across reuse, reopen and withdrawal',
  {skip:!native,timeout:120000},async t=>{
    // A different shifted-reciprocal source than the entry-point acceptance.
    const rows=[[-1,18],[0,9],[1,6],[4,3],[7,2],[16,1],[7,2]],file=tableFor(rows)
    const expected=referenceProjective(rows),sourceHash=hash(Buffer.from(file['observations.csv']))
    const qEn=discovery+'. Evaluate at 3, -5, -2, 100',reuseEn='Evaluate the learned relationship at 5, -2, -9'
    const reopenHe='חשב את הקשר שנלמד עבור 2, -2, 8',qHe='מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור -4, -2, 5.'
    const warning='הראיות לקשר המתמטי השמור אינן זמינות. בקשו ללמוד אותו שוב מהמקור.'
    const result=await run(file,'Count rows','en',{browser:async s=>{
      const renderer=await launchNativeChatRenderer(join(root,'apps/desktop')),commands=[],pageErrors=[],artifacts=[]
      let page,locale='en'
      const assertLocal=answer=>{assert.equal(answer.state,'done');assert.equal(answer.inputTokens+answer.outputTokens,0);assert.deepEqual(answer.calls,[])}
      const dataWork=calls=>calls.filter(c=>['inspect','query','polynomial','projective'].includes(c.op))
      async function awaitChat(predicate){
        for(let i=0;i<200;i++){
          const chat=await s.load();if(predicate(chat))return chat
          await new Promise(resolve=>setTimeout(resolve,50))
        }
        assert.fail(JSON.stringify({commands,pageErrors,body:await page.locator('body').innerText()}))
      }
      async function open(lang,chat){
        locale=lang
        page=await renderer.open({locale,owner:s.owner,title:chat.title,pageErrors,invoke:async(cmd,args)=>{
          commands.push({command:cmd,op:args.message?.op})
          try{return await s.invoke(cmd,args)}catch(e){
            // Actual native refusal is allowed and tested. A transport or
            // unexpected command is still a fatal fixture failure.
            if(!String(e.message).startsWith('data_'))pageErrors.push(`${cmd}.${args.message?.op??''}: ${e.message}`)
            throw e
          }
        }})
        await page.getByText(chat.messages.findLast(m=>m.role==='user').content,{exact:true}).last().waitFor()
        // Capture the actual CopyButton clipboard write inside this private
        // browser origin without touching the user's system clipboard.
        await page.evaluate(()=>{
          window.__projectiveClipboard=[]
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__projectiveClipboard.push(value)}}})
        })
      }
      async function ask(question){
        const prior=await s.load(),before=s.calls.length
        await askBrowser(page,question,locale)
        const chat=await awaitChat(c=>c.messages.length===prior.messages.length+2&&c.messages.at(-1)?.state==='done')
        assert.equal(chat.messages.at(-2).content,question)
        const answer=chat.messages.at(-1);assertLocal(answer)
        return {chat,answer,article:page.locator('#sd-turn-'+answer.id),calls:s.calls.slice(before)}
      }
      async function copy(article,label){
        const before=await page.evaluate(()=>window.__projectiveClipboard.length)
        await article.getByRole('button',{name:label,exact:true}).click()
        await page.waitForFunction(n=>window.__projectiveClipboard.length===n+1,before)
        return page.evaluate(()=>window.__projectiveClipboard.at(-1))
      }
      async function visible(turn,values,reused){
        const proof=verifiedProjective(turn.answer.data,s.owner,s.grant.id)
        assert.ok(proof,turn.answer.content);assert.deepEqual(proof.coefficients,expected)
        assert.equal(proof.reused,reused?true:undefined)
        const pole=locale==='he'?'לא מוגדר (מכנה אפס)':'undefined (zero denominator)'
        const expectedRows=values.map(([arg,value])=>[arg,value??pole])
        const table=turn.article.locator('.sdDataResult > .sdDataTable').first()
        await table.waitFor()
        const actual=await table.locator('tbody tr').evaluateAll(items=>items.map(row=>[...row.querySelectorAll('td')].map(cell=>({text:cell.textContent,dir:cell.getAttribute('dir')}))))
        assert.deepEqual(actual.map(row=>row.map(cell=>cell.text)),expectedRows)
        assert.ok(actual.every((row,i)=>row[0].dir==='ltr'&&row[1].dir===(values[i][1]===null?'auto':'ltr')))
        const narrative=await turn.article.locator('.sdDataAnswer').innerText()
        assert.match(narrative,locale==='he'?/קשר.*ליניארית־שברית/u:/linear-fractional rule/u)
        assert.ok(narrative.includes(pole))
        if(locale==='he')assert.equal(await turn.article.locator('.sdDataAnswer p').nth(1).getAttribute('dir'),'auto')
        const tableCopy=await copy(turn.article,locale==='he'?'העתקת החישובים המותנים':'Copy conditional evaluations')
        const messageCopy=await copy(turn.article,locale==='he'?'העתקת הודעה':'Copy message')
        // Spreadsheet-safe tabular copy quotes leading minus fractions so
        // they are pasted as text; the message copy retains literal notation.
        const clipboardRows=tableCopy.split('\n').slice(1).map(line=>line.split('\t'))
        assert.deepEqual(clipboardRows.map(row=>row.map(cell=>cell.replace(/^'(?=-\d+\/\d+$)/u,''))),expectedRows)
        for(const [arg,value] of values)assert.ok(messageCopy.includes(`X = ${arg} → Y = **${value??pole}**`),messageCopy)
        artifacts.push({locale,answer:turn.answer,rows:actual,narrative,tableCopy,messageCopy,calls:turn.calls})
      }
      try{
        assert.equal(s.sourceHash(),sourceHash)
        await open('en',s.initial)
        const first=await ask(qEn)
        await visible(first,[['3','18/5'],['-5','-6'],['-2',null],['100','3/17']],false)
        assert.deepEqual(dataWork(first.calls).map(c=>c.op),['inspect','query','polynomial','projective','query'])
        const reused=await ask(reuseEn)
        await visible(reused,[['5','18/7'],['-2',null],['-9','-18/7']],true)
        assert.deepEqual(reused.calls.map(c=>c.op),['list','projective','list'])
        await page.close()
        const reopened=await s.reopen()
        assert.deepEqual(reopened.chat.messages.at(-1).data,reused.answer.data)
        await open('he',reopened.chat)
        const restored=await ask(reopenHe)
        await visible(restored,[['2','9/2'],['-2',null],['8','9/5']],false)
        assert.equal(restored.calls.filter(c=>c.op==='query').length,2)
        const he=await ask(qHe)
        await visible(he,[['-4','-9'],['-2',null],['5','18/7']],false)
        assert.equal(he.calls.filter(c=>c.op==='query').length,2)
        const rational=await ask('חשב את הקשר שנלמד עבור 1/2, -3/5, -2, 2/4')
        await visible(rational,[['1/2','36/5'],['-3/5','90/7'],['-2',null],['1/2','36/5']],true)
        assert.deepEqual(rational.calls.map(c=>c.op),['list','projective','list'])
        await page.close()
        const candidate=structuredClone(await s.load()),forged=candidate.messages.at(-1)
        forged.data.verification.projective.owner='ab'.repeat(16)
        assert.notEqual(forged.data.verification.projective.owner,s.owner)
        forged.content='FORGED OWNER CLAIM 999999'
        const saved=await s.send({op:'journal_save',rev:candidate.rev,chat:candidate});assert.ok(saved.rev>candidate.rev)
        await open('he',await s.load())
        const invalid=page.locator('#sd-turn-'+forged.id)
        await invalid.getByText(warning,{exact:true}).waitFor()
        assert.equal(await invalid.locator('.sdDataAnswer,.sdDataResult > .sdDataTable').count(),0)
        assert.equal(await invalid.getByRole('button',{name:'הקראה בקול',exact:true}).count(),0)
        assert.equal(await invalid.getByText('FORGED OWNER CLAIM 999999',{exact:false}).count(),0)
        const withheldCopy=await copy(invalid,'העתקת הודעה');assert.equal(withheldCopy,warning)
        const denied=await ask('חשב את הקשר שנלמד עבור 5, -2')
        assert.equal(denied.answer.data,undefined);assert.match(denied.answer.content,/לא נמצא קשר מאומת מתאים/u)
        assert.deepEqual(dataWork(denied.calls),[])
        const revokeStart=s.calls.length
        await page.getByRole('button',{name:'ניתוק '+s.grant.name,exact:true}).click()
        const detached=await awaitChat(c=>c.datasets?.length===0)
        assert.equal(detached.messages.length,denied.chat.messages.length)
        await page.locator('.sdDatasetList').waitFor({state:'detached'})
        assert.deepEqual(s.calls.slice(revokeStart).map(c=>c.op),['revoke'])
        await assert.rejects(s.send({op:'list'}),/data_expired/u)
        const after=await ask('חשב את הקשר שנלמד עבור 12, -2')
        assert.equal(after.answer.data,undefined);assert.match(after.answer.content,/בחרו שוב את טבלת המקור המקומית/u)
        assert.equal(after.chat.messages.at(-2).localOnly,true);assert.deepEqual(after.calls,[])
        assert.deepEqual(pageErrors,[]);assert.ok(!commands.some(c=>c.command==='infer'&&c.op!=='models'))
        assert.equal(s.sourceHash(),sourceHash)
        return {sourceHash,expected,checkpoint:reopened.checkpoint,artifacts,forged:{warning,copy:withheldCopy,denied:denied.answer,calls:denied.calls},
          withdrawal:after.answer,withdrawalCalls:after.calls,commands,contextCalls:s.contextCalls,pageErrors}
      }finally{await renderer.browser.close()}
    }})
    assert.equal(result.browser.artifacts.length,5)
    t.diagnostic(JSON.stringify({sourceHash:result.browser.sourceHash,nativeRestart:result.browser.checkpoint.binding,
      visible:result.browser.artifacts.map(a=>({locale:a.locale,rows:a.rows,calls:a.calls.map(c=>c.op)})),
      forged:result.browser.forged.warning,withdrawn:result.browser.withdrawal.content,modelCalls:0}))
  })

test('actual Hebrew composer renders and copies independently verified rational polynomial inputs and outputs',
  {skip:!native,timeout:90000},async t=>{
    const rows=[[-3,2],[0,1],[3,2],[6,5],[9,10]],file=tableFor(rows)
    const question='מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור 2/-4, 2/3, 0.'
    const result=await run(file,'Count rows','en',{browser:async s=>{
      const renderer=await launchNativeChatRenderer(join(root,'apps/desktop')),pageErrors=[],commands=[]
      try{
        const page=await renderer.open({locale:'he',owner:s.owner,title:s.initial.title,pageErrors,invoke:async(cmd,args)=>{
          commands.push({command:cmd,op:args.message?.op})
          try{return await s.invoke(cmd,args)}catch(e){pageErrors.push(`${cmd}.${args.message?.op??''}: ${e.message}`);throw e}
        }})
        await page.getByText(s.initial.messages.at(-2).content,{exact:true}).last().waitFor()
        await page.evaluate(()=>{
          window.__fractionClipboard=[]
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__fractionClipboard.push(value)}}})
        })
        const before=s.calls.length
        await askBrowser(page,question,'he')
        let chat
        for(let i=0;i<200;i++){
          chat=await s.load()
          if(chat.messages.length===4&&chat.messages.at(-1)?.state==='done')break
          await new Promise(resolve=>setTimeout(resolve,50))
        }
        assert.equal(chat.messages.length,4,JSON.stringify({commands,pageErrors}));assert.equal(chat.messages.at(-1).state,'done')
        const answer=chat.messages.at(-1),proof=verifiedFractionalLaw(answer.data,s.owner,s.grant.id)
        assert.ok(proof,answer.content);assert.deepEqual(proof.coefficients,referencePolynomial(rows))
        assert.equal(answer.inputTokens+answer.outputTokens,0);assert.deepEqual(answer.calls,[])
        const article=page.locator('#sd-turn-'+answer.id),table=article.locator('.sdDataResult > .sdDataTable').first()
        await table.waitFor()
        const visible=await table.locator('tbody tr').evaluateAll(items=>items.map(row=>[...row.querySelectorAll('td')].map(cell=>[cell.textContent,cell.getAttribute('dir')])))
        assert.deepEqual(visible,[[['-1/2','ltr'],['37/36','ltr']],[['2/3','ltr'],['85/81','ltr']],[['0','ltr'],['1','ltr']]])
        await article.getByRole('button',{name:'העתקת החישובים המותנים',exact:true}).click()
        await page.waitForFunction(()=>window.__fractionClipboard.length===1)
        await article.getByRole('button',{name:'העתקת הודעה',exact:true}).click()
        await page.waitForFunction(()=>window.__fractionClipboard.length===2)
        const [tableCopy,messageCopy]=await page.evaluate(()=>window.__fractionClipboard)
        assert.match(tableCopy,/'-1\/2\t37\/36/u);assert.match(messageCopy,/X = -1\/2 → Y = \*\*37\/36\*\*/u)
        assert.deepEqual(pageErrors,[]);assert.ok(!commands.some(c=>c.command==='infer'&&c.op!=='models'))
        return {answer,visible,tableCopy,messageCopy,calls:s.calls.slice(before),commands,contextCalls:s.contextCalls,pageErrors}
      }finally{await renderer.browser.close()}
    }})
    t.diagnostic(JSON.stringify({rows:result.browser.visible,calls:result.browser.calls.map(c=>c.op),modelCalls:0}))
  })

const chainTable=(rows,fields=['X','Y','Z'])=>({'chain.csv':fields.join(',')+'\n'+rows.map(row=>row.join(',')).join('\n')+'\n'})
const chainRows=[[30,2,60],[20,3,30],[15,4,20],[12,5,15],[10,6,12],[12,5,15]]
const chainFirst='Find the exact mathematical relationship between X and Y'
const chainSecond='Find the exact mathematical relationship between Y and Z'
const composeQuestion='Compose the verified relationships from X through Y to Z. Evaluate at 1/2, 0, 60, 40, 12.'
const composeNext='Evaluate the composed relationship at 1/3, 60, 0'
const chainQueries=turn=>turn.calls.filter(c=>c.op==='query').length

test('two separately verified projective laws compose with both poles, bounded warm reuse and actual journal restart',
  {skip:!native,timeout:120000},async t=>{
    const files=chainTable(chainRows),questions=[chainFirst,chainSecond,composeQuestion,composeNext]
    const result=await run(files,questions),first=result.turns[0].answer,second=result.turns[1].answer
    assert.deepEqual(verifiedProjective(first.data,result.owner)?.coefficients,referenceProjective(chainRows.map(row=>row.slice(0,2))))
    assert.deepEqual(verifiedProjective(second.data,result.owner)?.coefficients,referenceProjective(chainRows.map(row=>row.slice(1))))
    const composed=result.turns[2].answer,c=verifiedLawComposition(composed.data,result.owner,result.grant.id)
    assert.ok(c,composed.content+' '+JSON.stringify(result.calls));assert.equal(c.proof.reused,true)
    assert.deepEqual(c.first.coefficients,['0','60','1','0']);assert.deepEqual(c.second.coefficients,['0','60','1','-1'])
    assert.deepEqual(c.proof.operands.map(op=>op.receipt.rows),[[['6','6','6','6','5']],[['6','6','6','6','5']]])
    assert.deepEqual(c.proof.intermediates,[['120','1'],null,['1','1'],['3','2'],['5','1']])
    assert.deepEqual(c.proof.values,[['60','119'],null,null,['120','1'],['15','1']])
    assert.deepEqual(c.proof.poles,[null,'first','second',null,null])
    assert.deepEqual(composed.data.rows,[['1/2','120','60/119'],['0',null,null],['60','1',null],['40','3/2','120'],['12','5','15']])
    assert.deepEqual(result.turns[2].calls.map(c=>c.op),['list','projective','projective','list'])
    const later=verifiedLawComposition(result.answer.data,result.owner);assert.ok(later,result.answer.content)
    assert.deepEqual(later.proof.values,[['60','179'],null,null]);assert.deepEqual(later.proof.poles,[null,'second','first'])
    assert.equal(later.proof.turn,c.proof.turn);assert.deepEqual(result.turns[3].calls.map(c=>c.op),['list','projective','projective','list'])
    const copy=readableAnswer([],result.answer,'en',result.owner)
    assert.match(copy,/60\/179/u);assert.match(copy,/undefined \(first relationship: zero denominator\)/u)
    assert.match(copy,/undefined \(second relationship: zero denominator\)/u)
    assert.match(copy,/First relationship proof/u);assert.match(copy,/Second relationship proof/u)
    const cold=await run(files,questions,'en',{restartAt:2}),coldProof=verifiedLawComposition(cold.turns[2].answer.data,cold.owner)
    assert.ok(coldProof,cold.turns[2].answer.content+' '+JSON.stringify(cold.calls));assert.equal(coldProof.proof.reused,undefined)
    assert.equal(cold.restarts.length,1);assert.equal(chainQueries(cold.turns[2]),4)
    assert.deepEqual(cold.turns[2].answer.data.rows,composed.data.rows)
    assert.equal(cold.turns[2].calls.filter(x=>x.op==='inspect').length,1)
    assert.deepEqual(cold.turns[3].calls.map(c=>c.op),['list','projective','projective','list'])
    const restored=await run(files,questions,'en',{restartAt:3})
    assert.ok(verifiedLawComposition(restored.answer.data,restored.owner),restored.answer.content)
    assert.equal(restored.restarts.length,1);assert.equal(chainQueries(restored.turns[3]),4)
    assert.deepEqual(restored.answer.data.rows,result.answer.data.rows)
    const off=await run(files,questions,'en',{policy:'off'})
    assert.equal(chainQueries(off.turns[2]),4);assert.equal(chainQueries(off.turns[3]),4)
    assert.deepEqual(off.answer.data.rows,result.answer.data.rows)
    t.diagnostic(JSON.stringify({composition:c.proof,live:later.proof.values,warmQueries:chainQueries(result.turns[2]),
      coldQueries:chainQueries(cold.turns[2]),restoredFollowupQueries:chainQueries(restored.turns[3]),optOut:[chainQueries(off.turns[2]),chainQueries(off.turns[3])],
      nativeRestart:cold.restarts[0].checkpoint.binding,modelCalls:0}))
  })

test('composition preserves a canceled first pole and crosses affine to polynomial in Hebrew without assuming semantic links',
  {skip:!native,timeout:90000},async()=>{
    // The two composed maps algebraically simplify to X, but X=0 remains
    // outside the first map's domain and must never become a valid result.
    const canceledRows=[[1,12,1],[2,6,2],[3,4,3],[4,3,4],[6,2,6],[12,1,12]]
    const canceled=await run(chainTable(canceledRows),[chainFirst,chainSecond,
      'Compose the verified relationships from X through Y to Z. Evaluate at 0, 1/2, -3/5'])
    const c=verifiedLawComposition(canceled.answer.data,canceled.owner)
    assert.ok(c,canceled.answer.content);assert.deepEqual(c.proof.values,[null,['1','2'],['-3','5']])
    assert.deepEqual(c.proof.poles,['first',null,null])
    const rows=[1,3,5,7,9].map(x=>[x,2*x+1,(2*x+1)**2+1])
    const he=await run(chainTable(rows),['מצא את הקשר הליניארי המדויק בין X לבין Y',
      'מצא את הקשר המתמטי המדויק בין Y לבין Z','הרכב את הקשרים המאומתים מ־X דרך Y אל Z. חשב עבור 1/2, -3/5, 0.',
      'חשב את הקשר המורכב עבור 2/3, 0'],'he',{restartAt:3})
    const mixed=verifiedLawComposition(he.turns[2].answer.data,he.owner)
    assert.ok(mixed,he.turns[2].answer.content);assert.deepEqual(mixed.first.coefficients,['2','1','1']);assert.deepEqual(mixed.second.coefficients,['1','0','1','1'])
    assert.deepEqual(mixed.proof.intermediates,[['2','1'],['-1','5'],['1','1']]);assert.deepEqual(mixed.proof.values,[['5','1'],['26','25'],['2','1']])
    const rechecked=verifiedLawComposition(he.answer.data,he.owner);assert.ok(rechecked,he.answer.content)
    assert.deepEqual(rechecked.proof.values,[['58','9'],['2','1']]);assert.equal(chainQueries(he.turns[3]),4)
    assert.match(he.answer.content,/הקשר הראשון/u);assert.match(readableAnswer([],he.answer,'he',he.owner),/58\/9/u)
    const semanticallyEqual=chainTable(rows.map(([x,y,z])=>[x,y,y,z]),['X','Y','Other','Z'])
    const unrelated=await run(semanticallyEqual,[chainFirst,'Find the exact mathematical relationship between Other and Z',composeQuestion])
    assert.equal(unrelated.answer.data,undefined);assert.match(unrelated.answer.content,/preceding two turns/u)
    assert.deepEqual(unrelated.turns[2].calls,[])
  })

test('composition withholds changed or withdrawn authority, forged chains and stage-specific arithmetic overflow',
  {skip:!native,timeout:150000},async()=>{
    const files=chainTable(chainRows),questions=[chainFirst,chainSecond,composeQuestion,composeNext]
    for(const options of [
      {alterAt:2,alterHistory:c=>{c.messages[1].data.verification.projective.coefficients[1]='61'}},
      {alterAt:2,alterHistory:c=>{c.messages[2].content='Find the exact mathematical relationship between Z and Y'}},
      {alterAt:2,alterHistory:c=>{c.messages[3].data.investigation.steps[1].rows[0][2]='0'}},
      {alterAt:2,alterHistory:c=>{c.messages[0].datasets[0].id='foreign'}},
    ]){
      const a=await run(files,questions.slice(0,3),'en',options)
      assert.equal(a.answer.data,undefined);assert.match(a.answer.content,/preceding two turns/u);assert.deepEqual(a.turns[2].calls,[])
    }
    for(const alter of [p=>{p.owner='foreign'},p=>{p.intermediates[0]=['999','1']},p=>{p.poles[1]='second'},
      p=>{p.operands[0].receipt.verification.projective.coefficients[1]='61'},p=>{p.turn='other'}]){
      const a=await run(files,questions,'en',{restartAt:3,alterAt:3,alterHistory:c=>alter(c.messages[5].data.verification.lawComposition)})
      assert.equal(a.answer.data,undefined);assert.match(a.answer.content,/preceding two turns/u);assert.deepEqual(a.turns[3].calls,[])
    }
    const verified=await run(files,questions.slice(0,3)),forged=structuredClone(verified.answer.data)
    forged.verification.lawComposition.owner='foreign'
    assert.match(lawCompositionWarning(forged,'en',verified.owner),/composition evidence is unavailable/u)
    assert.match(readableAnswer([],{...verified.answer,data:forged,content:'FORGED CHAIN 999'},'en',verified.owner),/composition evidence is unavailable/u)
    const revoked=await run(files,questions,'en',{restartAt:3,revokeAt:3})
    assert.equal(revoked.answer.data,undefined);assert.match(revoked.answer.content,/Access expired/u)
    const changed=await run(files,questions,'en',{changeAt:3})
    assert.equal(changed.answer.data,undefined);assert.match(changed.answer.content,/source changed/u)
    const detached=await run(files,questions,'en',{detachAt:3})
    assert.equal(detached.answer.data,undefined);assert.match(detached.answer.content,/unchanged original local table.*both/u);assert.deepEqual(detached.turns[3].calls,[])
    const corrupted=await run(files,questions.slice(0,3),'en',{tamperStage:(op,observation,result)=>{
      if(op==='projective'&&observation.anchors[0][0]==='2')result.values[0]=['999','1']
    }})
    assert.equal(corrupted.answer.data,undefined);assert.match(corrupted.answer.content,/consistency checks/u)
    const huge='1/170141183460469231731687303715884105727'
    const firstOverflow=await run(files,[chainFirst,chainSecond,'Compose the verified relationships from X through Y to Z. Evaluate at '+huge])
    assert.equal(firstOverflow.answer.data,undefined);assert.match(firstOverflow.answer.content,/first relationship exceeds/u)
    const quadratic=chainTable([1,2,3,4,5].map(x=>[x,x,x*x]))
    const secondOverflow=await run(quadratic,['Find the exact linear relationship between X and Y',chainSecond,
      'Compose the verified relationships from X through Y to Z. Evaluate at '+huge])
    assert.equal(secondOverflow.answer.data,undefined);assert.match(secondOverflow.answer.content,/second relationship exceeds/u)
  })

test('actual offline composer renders two independent law proofs and exact sequential poles across restart and withdrawal',
  {skip:!native,timeout:120000},async t=>{
    const files=chainTable(chainRows),sourceHash=hash(Buffer.from(files['chain.csv']))
    const result=await run(files,'Count rows','en',{browser:async s=>{
      const renderer=await launchNativeChatRenderer(join(root,'apps/desktop')),commands=[],pageErrors=[]
      let page,locale='en'
      async function awaitChat(predicate){
        for(let i=0;i<200;i++){
          const chat=await s.load();if(predicate(chat))return chat
          await new Promise(resolve=>setTimeout(resolve,50))
        }
        assert.fail(JSON.stringify({commands,pageErrors,body:await page.locator('body').innerText()}))
      }
      async function open(lang,chat){
        locale=lang
        page=await renderer.open({locale,owner:s.owner,title:chat.title,pageErrors,invoke:async(cmd,args)=>{
          commands.push({command:cmd,op:args.message?.op})
          try{return await s.invoke(cmd,args)}catch(e){if(!String(e.message).startsWith('data_'))pageErrors.push(`${cmd}.${args.message?.op??''}: ${e.message}`);throw e}
        }})
        await page.getByText(chat.messages.findLast(m=>m.role==='user').content,{exact:true}).last().waitFor()
        await page.evaluate(()=>{
          window.__composedClipboard=[]
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__composedClipboard.push(value)}}})
        })
      }
      async function ask(question){
        const prior=await s.load(),before=s.calls.length
        await askBrowser(page,question,locale)
        const chat=await awaitChat(c=>c.messages.length===prior.messages.length+2&&c.messages.at(-1)?.state==='done')
        const answer=chat.messages.at(-1)
        assert.equal(answer.inputTokens+answer.outputTokens,0);assert.deepEqual(answer.calls,[])
        return {chat,answer,calls:s.calls.slice(before),article:page.locator('#sd-turn-'+answer.id)}
      }
      async function copy(article,label){
        const before=await page.evaluate(()=>window.__composedClipboard.length)
        await article.getByRole('button',{name:label,exact:true}).click()
        await page.waitForFunction(n=>window.__composedClipboard.length===n+1,before)
        return page.evaluate(()=>window.__composedClipboard.at(-1))
      }
      async function displayed(turn,expected){
        const verified=verifiedLawComposition(turn.answer.data,s.owner,s.grant.id);assert.ok(verified,turn.answer.content)
        const root=turn.article.getByRole('region',{name:locale==='he'?'חישוב מאומת בשני שלבים':'Verified two-stage calculation'})
        await root.waitFor()
        const table=root.locator(':scope > .sdDataTable')
        const visible=await table.locator('tbody tr').evaluateAll(items=>items.map(row=>[...row.querySelectorAll('td')].map(cell=>[cell.textContent,cell.getAttribute('dir')])))
        assert.deepEqual(visible.map(row=>row.map(cell=>cell[0])),expected)
        assert.ok(visible.every(row=>row[0][1]==='ltr'&&row.slice(1).every(cell=>cell[1]===(/^(?:undefined|לא מוגדר)/u.test(cell[0])?'auto':'ltr'))))
        const both=root.locator(':scope > details.sdDataProof');await both.locator(':scope > summary').click()
        assert.equal(await both.locator(':scope > details.sdDataProof').count(),2)
        const tableCopy=await copy(turn.article,locale==='he'?'העתקת החישובים המותנים':'Copy conditional evaluations')
        const messageCopy=await copy(turn.article,locale==='he'?'העתקת הודעה':'Copy message')
        assert.deepEqual(tableCopy.split('\n').slice(1).map(line=>line.split('\t')),expected)
        assert.ok(messageCopy.includes(locale==='he'?'הוכחת הקשר השני':'Second relationship proof'))
        return {answer:turn.answer,visible,tableCopy,messageCopy,calls:turn.calls}
      }
      try{
        await open('en',s.initial)
        const a=await ask(chainFirst),b=await ask(chainSecond)
        assert.ok(verifiedProjective(a.answer.data,s.owner)&&verifiedProjective(b.answer.data,s.owner))
        const first=await ask(composeQuestion)
        const firstPole='undefined (first relationship: zero denominator)',secondPole='undefined (second relationship: zero denominator)'
        const en=await displayed(first,[['1/2','120','60/119'],['0',firstPole,firstPole],['60','1',secondPole],['40','3/2','120'],['12','5','15']])
        assert.deepEqual(first.calls.map(c=>c.op),['list','projective','projective','list'])
        await page.close()
        const reopened=await s.reopen();await open('he',reopened.chat)
        const later=await ask('חשב את הקשר המורכב עבור 1/3, 60, 0')
        const firstHe='לא מוגדר (מכנה אפס בקשר הראשון)',secondHe='לא מוגדר (מכנה אפס בקשר השני)'
        const he=await displayed(later,[['1/3','180','60/179'],['60','1',secondHe],['0',firstHe,firstHe]])
        assert.equal(chainQueries(later),4)
        const warm=await ask('חשב את הקשר המורכב עבור 60, 0')
        assert.deepEqual(verifiedLawComposition(warm.answer.data,s.owner)?.proof.poles,['second','first'])
        assert.deepEqual(warm.calls.map(c=>c.op),['list','projective','projective','list'])
        await page.close()
        const candidate=structuredClone(await s.load()),forged=candidate.messages.at(-1)
        forged.data.verification.lawComposition.owner='ab'.repeat(16);forged.content='FORGED COMPOSED CLAIM 999'
        const saved=await s.send({op:'journal_save',rev:candidate.rev,chat:candidate});assert.ok(saved.rev>candidate.rev)
        await open('he',await s.load())
        const invalid=page.locator('#sd-turn-'+forged.id),warning='הראיות להרכבת הקשרים המתמטיים השמורה אינן זמינות. בקשו ללמוד שוב את שני הקשרים מהמקור.'
        await invalid.getByText(warning,{exact:true}).waitFor()
        assert.equal(await invalid.locator('.sdDataAnswer,.sdDataResult > .sdDataTable').count(),0)
        assert.equal(await invalid.getByRole('button',{name:'הקראה בקול',exact:true}).count(),0)
        assert.equal(await copy(invalid,'העתקת הודעה'),warning)
        const refused=await ask('חשב את הקשר המורכב עבור 0, 60');assert.equal(refused.answer.data,undefined);assert.deepEqual(refused.calls,[])
        await page.getByRole('button',{name:'ניתוק '+s.grant.name,exact:true}).click()
        await awaitChat(c=>c.datasets?.length===0);await page.locator('.sdDatasetList').waitFor({state:'detached'})
        await assert.rejects(s.send({op:'list'}),/data_expired/u)
        const detached=await ask('חשב את הקשר המורכב עבור 0');assert.equal(detached.answer.data,undefined);assert.deepEqual(detached.calls,[])
        assert.match(detached.answer.content,/שני הקשרים המדויקים/u);assert.equal(detached.chat.messages.at(-2).localOnly,true)
        assert.equal(s.sourceHash(),sourceHash);assert.deepEqual(pageErrors,[]);assert.ok(!commands.some(c=>c.command==='infer'&&c.op!=='models'))
        return {sourceHash,en,he,warm:warm.answer,checkpoint:reopened.checkpoint,warning,refused:refused.answer,detached:detached.answer,
          commands,contextCalls:s.contextCalls,pageErrors}
      }finally{await renderer.browser.close()}
    }})
    t.diagnostic(JSON.stringify({en:result.browser.en.visible,he:result.browser.he.visible,sourceHash,checkpoint:result.browser.checkpoint.binding,
      warm:result.browser.warm.data.rows,detached:result.browser.detached.content,modelCalls:0}))
  })

test('cross-source law syntax requires an authored invertible coordinate conversion',()=>{
  assert.deepEqual(sourceLawSegment('Find the exact relationship between X and Y in source "Rates and totals.csv".'),
    {name:'Rates and totals.csv',base:'Find the exact relationship between X and Y',valid:true})
  assert.deepEqual(crossSourceLawRequest('Compose the verified source relationships from X through Y mapped to U to Z; map with multiplier -2/4 and offset 1/2. Evaluate at 12, 1/2.'),
    {fields:['X','Y','U','Z'],mapping:{multiplier:'-1/2',offset:'1/2'},arguments:['12','1/2'],valid:true})
  assert.equal(crossSourceLawRequest('Compose the verified source relationships from X through Y mapped to U to Z; map with multiplier 0 and offset 1').valid,false)
  assert.equal(crossSourceLawRequest('Compose the verified source relationships from X through Y mapped to U to Z. Evaluate at 1').valid,false)
  assert.deepEqual(crossSourceLawRequest('הרכב את הקשרים המאומתים משני המקורות מ־X דרך Y מופה אל U עד Z; מכפיל 1/2 והיסט 1/2. חשב עבור 0.'),
    {fields:['X','Y','U','Z'],mapping:{multiplier:'1/2',offset:'1/2'},arguments:['0'],valid:true})
  assert.deepEqual(mapCoordinate(['-20','1'],{multiplier:'1/2',offset:'1/2'}),['-19','2'])
  assert.deepEqual(mapCoordinate(['3','2'],{multiplier:'-2/3',offset:'1'}),['0','1'])
  assert.equal(mapCoordinate(['170141183460469231731687303715884105727','1'],{multiplier:'2',offset:'0'}),undefined)
})

function crossSourceFiles(){
  const input=[-6,-3,2,3,4,5],middle=[-9,-3,-1,0,1,2,4,5,6,7,9,15]
  return {'source-first.csv':'X,Y\n'+input.map(x=>x+','+60/x).join('\n')+'\n',
    'source-second.csv':'U,Z\n'+middle.map(x=>x+','+24/(x-3)).join('\n')+'\n'}
}
const crossSourceQuestions=['Find the exact mathematical relationship between X and Y in source "source-first.csv".',
    'Find the exact mathematical relationship between U and Z in source "source-second.csv".',
    'Compose the verified source relationships from X through Y mapped to U to Z; map with multiplier 1/2 and offset 1/2. Evaluate at 2/4, 0, 12, -3.',
    'Evaluate this source composition at 6.']

test('two separately authorized exact source laws compose only through an explicit rational map', {skip:!native},async()=>{
  const files=crossSourceFiles(),questions=crossSourceQuestions
  const result=await run(files,questions,'en',{dual:true})
  const [first,second]=result.grants
  const operands=result.turns.slice(0,2).map(turn=>verifiedSourceLaw(turn.answer.data,result.owner))
  assert.deepEqual(operands.map(o=>o?.binding.id),[first.id,second.id])
  for(const [i,turn] of result.turns.slice(0,2).entries())
    assert.ok(turn.calls.filter(call=>call.op==='query').every(call=>JSON.stringify(call.sources)===JSON.stringify([result.grants[i].id])))
  const composed=result.turns[2].answer
  const reply=verifiedCrossSourceLaw(composed.data,result.owner)
  assert.ok(reply,composed.content)
  assert.deepEqual(reply.proof.operands.map(o=>o.source),[first.id,second.id])
  assert.deepEqual(reply.proof.poles,[null,'first','second',null])
  assert.deepEqual(composed.data.rows,[['1/2','120','121/2','48/115'],['0',null,null,null],['12','5','3',null],['-3','-20','-19/2','-48/25']])
  assert.deepEqual(result.turns[2].calls.filter(c=>c.op==='query').map(c=>c.sources),[[first.id],[first.id],[second.id],[second.id]])
  assert.deepEqual(result.answer.data.rows,[['6','10','11/2','48/5']])
  assert.match(readableAnswer([],composed,'en',result.owner),/48\/115/u)
  assert.match(readableAnswer([],composed,'he',result.owner),/מכנה אפס/u)
  const tampered=structuredClone(composed.data)
  tampered.verification.crossSourceLaw.mapped[0]=['61','1']
  tampered.rows[0][2]='61'
  assert.match(sourceLawWarning(tampered,'en',result.owner),/unavailable/u)
  const stale=await run(files,questions.slice(0,3),'en',{dual:true,revokeSecondAt:2})
  assert.equal(stale.answer.data,undefined);assert.ok(stale.turns[2].calls.some(call=>call.op==='list'&&call.error))
  const detached=await run(files,questions,'en',{dual:true,detachAt:3})
  assert.equal(detached.answer.data,undefined);assert.equal(detached.turns[3].calls.length,0)
  assert.match(detached.answer.content,/two unchanged local sources/u)
})

test('actual offline composer displays both verified sources, the authored conversion and pole stages',
  {skip:!native,timeout:90000},async t=>{
    const files=crossSourceFiles()
    const result=await run(files,crossSourceQuestions.slice(0,2),'en',{dual:true,dualBrowser:async s=>{
      const renderer=await launchNativeChatRenderer(join(root,'apps/desktop')),commands=[],pageErrors=[]
      let page,locale='en'
      async function awaitChat(predicate){
        for(let i=0;i<160;i++){
          const chat=s.load();if(predicate(chat))return chat
          await new Promise(resolve=>setTimeout(resolve,50))
        }
        assert.fail(JSON.stringify({commands,pageErrors,body:await page.locator('body').innerText()}))
      }
      async function open(lang){
        locale=lang
        const chat=s.load()
        page=await renderer.open({locale,owner:s.owner,title:chat.title,pageErrors,invoke:async(cmd,args)=>{
          commands.push({command:cmd,op:args.message?.op})
          return s.invoke(cmd,args)
        }})
        await page.getByText(chat.messages.findLast(m=>m.role==='user').content,{exact:true}).last().waitFor()
        await page.evaluate(()=>{
          window.__crossSourceClipboard=[]
          Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__crossSourceClipboard.push(value)}}})
        })
      }
      async function ask(question){
        const prior=s.load(),before=s.calls.length
        await askBrowser(page,question,locale)
        const chat=await awaitChat(c=>c.messages.length===prior.messages.length+2&&c.messages.at(-1)?.state==='done')
        const answer=chat.messages.at(-1)
        assert.equal(answer.inputTokens+answer.outputTokens,0);assert.deepEqual(answer.calls,[])
        return {answer,calls:s.calls.slice(before),article:page.locator('#sd-turn-'+answer.id)}
      }
      async function display(turn,rows){
        const he=locale==='he'
        const section=turn.article.getByRole('region',{name:he?'חישוב מאומת משני מקורות':'Verified cross-source calculation'})
        const table=section.locator(':scope > .sdDataTable')
        await table.waitFor()
        const visible=await table.locator('tbody tr').evaluateAll(items=>items.map(row=>[...row.querySelectorAll('td')].map(cell=>cell.textContent)))
        assert.deepEqual(visible,rows)
        const proofs=section.locator(':scope > details.sdDataProof')
        assert.equal(await proofs.count(),2)
        for(const [i,label] of ['source-first.csv','source-second.csv'].entries()){
          await proofs.nth(i).locator(':scope > summary').filter({hasText:label}).click()
          assert.ok(await proofs.nth(i).isVisible())
        }
        await turn.article.getByRole('button',{name:he?'העתקת החישובים המותנים':'Copy conditional evaluations',exact:true}).click()
        const copied=await page.evaluate(()=>window.__crossSourceClipboard.at(-1))
        assert.deepEqual(copied.split('\n').slice(1).map(line=>line.split('\t')),
          rows.map(row=>row.map(cell=>/^-[0-9]+\/[0-9]+$/u.test(cell)?"'"+cell:cell)))
        assert.equal(turn.calls.filter(c=>c.op==='query').length,4)
        return {visible,copied,answer:turn.answer,calls:turn.calls}
      }
      try{
        await open('en')
        const first=await ask(crossSourceQuestions[2])
        const p1='undefined (first relationship: zero denominator)',p2='undefined (second relationship: zero denominator)'
        const en=await display(first,[['1/2','120','121/2','48/115'],['0',p1,p1,p1],['12','5','3',p2],['-3','-20','-19/2','-48/25']])
        await page.close()
        await open('he')
        const next=await ask('חשב את הרכבת המקורות עבור 6, 12')
        const he=await display(next,[['6','10','11/2','48/5'],['12','5','3','לא מוגדר (מכנה אפס בקשר השני)']])
        await page.getByRole('button',{name:'ניתוק source-second.csv',exact:true}).click()
        await awaitChat(c=>c.datasets?.length===1)
        const refused=await ask('חשב את הרכבת המקורות עבור 6')
        assert.equal(refused.answer.data,undefined)
        assert.equal(refused.calls.filter(c=>c.op==='query').length,0)
        assert.deepEqual(s.sourceHashes(),Object.values(files).map(file=>hash(Buffer.from(file))))
        assert.deepEqual(pageErrors,[]);assert.ok(!commands.some(c=>c.command==='infer'&&c.op!=='models'))
        return {en,he,refused:refused.answer,sourceHashes:s.sourceHashes(),commands,pageErrors}
      }finally{await renderer.browser.close()}
    }})
    t.diagnostic(JSON.stringify({en:result.browser.en.visible,he:result.browser.he.visible,sourceHashes:result.browser.sourceHashes,
      refused:result.browser.refused.content,modelCalls:0}))
  })
