// Paired production executor runs. Each arm uses a distinct, real native
// grant over the same immutable table and cold scratch, with composition
// disabled only in the conventional control bundle.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,realpathSync,mkdirSync,existsSync,statSync,readFileSync,writeFileSync,appendFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
async function engine(control=false,instance='live'){
  const bundle=await rolldown({input:'composition',platform:'node',plugins:[{
    name:'native-transport',resolveId(id){
      if(id==='composition')return '\0app'
      if(id==='@tauri-apps/api/core')return '\0ipc'
      if(control&&id==='./dataComposition')return '\0control'
    },load(id){
      if(id==='\0app')return ['agent','dataComposition','dataExact','analysisTrace'].map(name=>
        'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.composeIPC(cmd,args)'
      if(id==='\0control')return 'export {rememberOperand,operandRequest} from '+
        JSON.stringify(join(root,'apps/desktop/src/chat/dataComposition.ts'))+'; export const previousComposition=()=>undefined'
    }}]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=composition-'+control+'-'+instance+'.mjs').toString('base64'))
}

async function session(corpus,work,body,extra={}){
  if(!existsSync(work))mkdirSync(work,{mode:0o700})
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{
    env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work,...extra},
    stdio:['pipe','pipe','inherit']})
  const closed=once(broker,'close')
  const frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(){
    while(true){
      const {done,value}=await frames.next()
      assert.ok(!done,'native source session closed')
      const raw=value.match(/SD_RESULT=(.*)/)?.[1]
      if(raw)return JSON.parse(raw)
    }
  }
  try{
    const first=await read(),{owner,grant}=first
    return await body(owner,grant,async message=>{
      broker.stdin.write(JSON.stringify(message)+'\n')
      const frame=await read()
      if(frame.error)throw Error(frame.error)
      return frame.answer
    },first)
  }finally{
    broker.stdin.end()
    const [status]=await closed
    assert.equal(status,0)
  }
}

function rational(value){
  // Independent rational cross multiplication. Accept either a terminating
  // decimal or an exact fraction, with no floating-point error allowance.
  let numerator,denominator
  if(value.includes('/')){
    const [n,d]=value.split('/')
    numerator=BigInt(n);denominator=BigInt(d)
  }else{
    numerator=BigInt(value.replace('.',''))
    denominator=10n**BigInt(value.split('.')[1]?.length??0)
  }
  assert.ok(denominator>0n)
  return {numerator,denominator}
}
function exactMean(value,sum,count){
  const a=rational(value),b=rational(sum)
  assert.equal(a.numerator*b.denominator*BigInt(count),b.numerator*a.denominator)
}

test('acquired exact operands answer subsequent full-population means with fewer native scans',
  {skip:!native,timeout:120000},async t=>{
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-compose-'))),corpus=join(dir,'files')
    mkdirSync(corpus)
    const names=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py','data_program.py']
    const paths=names.map(name=>join(root,'apps/desktop/scripts',name))
    const sizes=paths.map(path=>statSync(path).size),lines=paths.slice(0,-1).map(path=>readFileSync(path,'utf8').split('\n').length)
    const file=join(corpus,'modules.csv')
    writeFileSync(file,'Module,Bytes,Lines\n'+names.map((name,i)=>`${name},${sizes[i]},${lines[i]??''}\n`).join(''))
    t.after(()=>{rmSync(dir,{recursive:true,force:true});delete globalThis.composeIPC})
    const sequence=[['Sum Bytes','en'],['Count non-null Bytes','en'],['Average Bytes','en'],
      ['Count non-null Lines','en'],['Sum Lines','en'],['ממוצע Lines','he'],['Average Bytes where Lines > 0','en']]
    async function arm(control,changed=false){
      const api=await engine(control)
      return await session(corpus,join(dir,changed?'changed':control?'fixed':'acquired'),async(owner,grant,request)=>{
        let c={id:owner,model:'controlled',policy:'auto',datasets:[grant],messages:[],versions:[]}
        const turns=[]
        let contact,catalog,mutated=false
        globalThis.composeIPC=async(cmd,{message:m,observation})=>{
          if(cmd==='context_state'){
            const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
              {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
            return JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
          }
          if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
          if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
          if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
          assert.equal(cmd,'data','these exact operations need no language-model proposals')
          assert.equal(m.owner,owner)
          assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
          assert.ok(['list','inspect','query'].includes(m.op))
          const start=performance.now(),response=await request(m)
          contact.push({op:m.op,ms:performance.now()-start,rows:m.op==='query'?response.counts?.[0]?.rows:undefined,
            cached:response.cached,peakBytes:response.peakBytes})
          if(m.op==='inspect')catalog=response
          if(changed&&turns.length===2&&m.op==='list'&&!mutated){
            appendFileSync(file,'new-module,7,1\n')
            mutated=true
          }
          return response
        }
        for(const [question,locale] of changed?sequence.slice(0,3):sequence){
          const user={role:'user',id:crypto.randomUUID(),content:question,localOnly:true,datasets:[{...grant}]}
          c={...c,messages:[...c.messages,user]}
          contact=[]
          const answer={id:crypto.randomUUID(),role:'assistant',state:'done',model:c.model}
          if(!control&&!changed&&turns.length===2){
            const compiled=api.exactPlan(question,catalog,locale)
            // Verifier-side corruption, changed authority and opt-outs
            // must prevent composition even with matching visible prose.
            for(const change of [
              s=>s.policy='off',s=>s.policy='recent',s=>s.model='different',s=>s.origin='fork',
              s=>s.cutoff=Date.now(),s=>s.editBoundary=2,s=>s.datasets=structuredClone(s.datasets),
              s=>s.messages[0].datasets[0].version='changed',s=>s.messages[2].datasets[0].id='other',
              s=>s.messages[1].data.cached=true,s=>s.messages[1].data.investigation.steps[0].rows[0][0]='1',
              s=>s.messages[3].data.approximate=true,s=>s.messages[3].data.verification.operations=0,
              s=>s.messages[3].data.plan.sql='SELECT 0',s=>s.messages[3].state='stopped',
              s=>s.messages[1].soulOutcomes=[],s=>s.messages[2].content='Count all rows',
              s=>s.messages[3].data.investigation.steps[0].counts[0].rows='100'
            ]){
              const altered={...c,messages:structuredClone(c.messages)}
              change(altered)
              assert.equal(api.previousComposition(altered,catalog,locale,compiled),undefined,String(change))
            }
          }
          const start=performance.now()
          const output=await api.execute(c,locale,{installed:[c.model],signal:new AbortController().signal,
            phase(){},delta(){},evidence:data=>Object.assign(answer,data)})
          Object.assign(answer,output)
          if(changed&&turns.length===2){
            assert.ok(mutated)
            assert.equal(answer.data,undefined)
            assert.match(answer.content,/changed|reconnect|select/i)
            assert.ok(contact.every(c=>c.op!=='query'))
            return
          }
          assert.ok(answer.data?.complete,answer.content)
          assert.equal(answer.objective.phase,'complete')
          c.messages.push(answer)
          turns.push({question,answer,contact,ms:performance.now()-start})
        }
        return turns
      })
    }
    const fixed=await arm(true),acquired=await arm(false)
    for(const [i,turn] of acquired.entries()){
      const other=fixed[i].answer.data,d=turn.answer.data
      const expected=i===2?String(sizes.reduce((a,b)=>a+b,0)):i===5?String(lines.reduce((a,b)=>a+b,0)):undefined
      if(expected){
        const n=i===2?sizes.length:lines.length
        const actual=d.rows[0][0]
        exactMean(actual,expected,n)
        assert.ok(fixed[i].answer.content.includes('**'+actual+'**'))
        assert.ok(turn.answer.content.includes('**'+actual+'**'))
        assert.ok(d.verification.composition,JSON.stringify({turn,training:acquired.slice(i-2,i)}))
        assert.equal(d.cached,true);assert.equal(d.verification.operations,0)
        assert.equal(d.peakBytes,0);assert.equal(d.sql,'')
        assert.ok(!turn.answer.soulOutcomes?.length)
        assert.equal(turn.contact.filter(c=>c.op==='query').length,0)
        assert.equal(other.rows[0][0],expected);assert.equal(other.rows[0][1],String(n))
      }else{
        assert.deepEqual(d.rows,other.rows)
        assert.equal(d.verification.composition,undefined)
      }
    }
    const quantities=turns=>({queries:turns.flatMap(t=>t.contact).filter(c=>c.op==='query').length,
      fresh:turns.flatMap(t=>t.contact).filter(c=>c.op==='query'&&c.cached===false).length,
      population:turns.flatMap(t=>t.contact).filter(c=>c.op==='query'&&c.cached===false).reduce((n,c)=>n+Number(c.rows),0),
      nativeMs:Math.round(turns.flatMap(t=>t.contact).reduce((n,c)=>n+c.ms,0)),
      elapsedMs:Math.round(turns.reduce((n,t)=>n+t.ms,0))})
    const baseline=quantities(fixed),candidate=quantities(acquired)
    t.diagnostic(JSON.stringify({baseline,candidate}))
    assert.equal(baseline.queries,7);assert.equal(candidate.queries,5)
    assert.equal(baseline.fresh-candidate.fresh,2)
    assert.equal(baseline.population-candidate.population,2*sizes.length)
    // Change the actual authorized file after the first successful grant
    // check of the third turn. Its derived answer must never be published.
    await arm(false,true)
  })

const uid=()=>crypto.randomUUID().replaceAll('-','')

test('native-attested operands survive actual journal and broker reopening',
  {skip:!native,timeout:120000},async t=>{
    const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-compose-reopen-'))),corpus=join(dir,'files')
    const homes=statSync(dir).dev!==statSync('/private/tmp').dev?
      realpathSync(mkdtempSync('/private/tmp/souldex-compose-homes-')):undefined
    mkdirSync(corpus,{mode:0o700})
    const names=['data_worker.py','data_readers.py','data_investigation.py','data_sql.py','data_program.py']
    const sizes=names.map(name=>statSync(join(root,'apps/desktop/scripts',name)).size)
    const file=join(corpus,'modules.csv')
    const decimal=n=>(n<0?'-':'')+Math.floor(Math.abs(n)/1000)+'.'+String(Math.abs(n)%1000).padStart(3,'0')
    // Real sizes in bytes, and their signed exact kilobyte differences
    // from one measured module. The last difference is deliberately absent.
    const deltas=sizes.slice(0,-1).map(n=>n-sizes[0])
    writeFileSync(file,'Module,Bytes,Delta\n'+names.map((n,i)=>`${n},${sizes[i]},${i<deltas.length?decimal(deltas[i]):''}\n`).join(''))
    t.after(()=>{
      rmSync(dir,{recursive:true,force:true})
      if(homes)rmSync(homes,{recursive:true,force:true})
      delete globalThis.composeIPC
    })
    const explanation='How did you verify that?'
    const phases=[[['Sum Bytes','en'],['Count non-null Delta','en'],['Sum Delta','en'],
      ['Count non-null Bytes','en'],[explanation,'en']],
      [['Average Bytes','en']],
      [['ממוצע Delta','he'],['Average Bytes where Delta < 0','en']]]
    async function arm(name,{control=false,changed=false,tampered=false,modelFree=false}={}){
      const work=join(dir,name),id=uid(),qa=join(work,'.souldex-qa-collection-'+id)
      mkdirSync(work,{mode:0o700});mkdirSync(qa,{mode:0o700})
      writeFileSync(join(qa,'QA_COLLECTION_SESSION'),'souldex-qa-collection-session-v1\n',{mode:0o600})
      const env={SOULDEX_TEST_DOCUMENT_SESSION:qa,SOULDEX_TEST_OPERAND_JOURNAL:'1'}
      if(homes){
        const home=join(homes,'.souldex-qa-home-'+id)
        mkdirSync(home,{mode:0o700})
        writeFileSync(join(home,'QA_COLLECTION_HOME'),'souldex-qa-collection-home-v1\n',{mode:0o600})
        env.SOULDEX_TEST_DOCUMENT_SESSION_HOME=home
      }
      const turns=[]
      let created=false,originalGrant,workflowMs=0,probeMs=0
      try{
        for(let stage=0;stage<(changed||tampered?2:phases.length);stage++){
          const api=await engine(control,name+'-'+stage)
          const sessionStarted=performance.now()
          await session(corpus,work,async(owner,grant,request,first)=>{
            created=true
            assert.equal(first.checkpoint.mode,stage?'attach':'create')
            if(stage)assert.deepEqual(grant,originalGrant)
            else originalGrant=grant
            const common={owner,sources:[grant.id],versions:[grant.version]}
            let c=stage?(await request({...common,op:'journal_load'}))[0]:{
              id:owner,model:modelFree?'':'controlled',policy:'auto',title:'Module analysis',updated:Date.now(),
              datasets:[grant],messages:[],versions:[]}
            if(stage)assert.ok(c.rev>0&&c.messages.length>0)
            let contact,catalog,mutated=false,checkedProofs=0
            globalThis.composeIPC=async(cmd,{message:m,observation})=>{
              if(cmd==='context_state'){
                const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
                  {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
                return JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
              }
              if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
              if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
              if(cmd==='infer'&&m.op==='models')return {models:modelFree?[]:[c.model]}
              assert.equal(cmd,'data','the exact questions require no language-model proposals')
              assert.deepEqual(m.sources,common.sources);assert.deepEqual(m.versions,common.versions)
              assert.equal(m.owner,owner)
              assert.ok(['list','inspect','query','verify_operands'].includes(m.op))
              const start=performance.now(),response=await request(m)
              contact.push({op:m.op,ms:performance.now()-start,rows:m.op==='query'?response.counts?.[0]?.rows:undefined,
                cached:response.cached,verified:m.op==='verify_operands'?response.verified:undefined})
              if(m.op==='inspect')catalog=response
              if(m.op==='verify_operands'){
                checkedProofs++
                if(changed&&response.verified){
                  appendFileSync(file,'updated-module,7,-0.001\n')
                  mutated=true
                }
              }
              return response
            }
            const questions=modelFree&&stage===1?[...phases[stage],phases[stage][0]]:phases[stage]
            for(const [question,locale] of questions){
              const user={role:'user',id:uid(),content:question,localOnly:true,datasets:[{...grant}]}
              c={...c,messages:[...c.messages,user]};contact=[]
              const answer={id:uid(),role:'assistant',state:'done',model:c.model}
              // Independently test native authenticity against manipulated
              // journal fields before the first held-out average. This
              // control uses the broker directly and is outside timing.
              if(stage===1&&tampered&&question==='Average Bytes'){
                const probeStarted=performance.now()
                catalog=await request({...common,op:'inspect'})
                const plan=api.exactPlan(question,catalog,locale)
                const original=api.previousComposition(c,catalog,locale,plan)
                assert.ok(original?.attestation,'reopened renderer requires native proof')
                assert.deepEqual(await request({...common,op:'verify_operands',...original.attestation}),{verified:true})
                for(const change of [
                  x=>x.operands[0].receipt.rows[0][0]='123456',
                  x=>x.operands[0].receipt.counts[0].rows='99',
                  x=>x.operands[0].receipt.plan.sql='SELECT sum(\"Delta\") AS v1 FROM t0',
                  x=>x.operands[0].proof.token=uid(),
                  x=>x.operands[0].proof.turn=uid(),
                  x=>x.operandScope+='wrong-branch'
                ]){
                  const altered=structuredClone(original.attestation);change(altered)
                  assert.deepEqual(await request({...common,op:'verify_operands',...altered}),{verified:false})
                }
                for(const change of [s=>s.policy='off',s=>s.origin='fork',s=>s.cutoff=Date.now(),
                  s=>s.editBoundary=2,s=>s.messages[0].datasets[0].id=uid(),
                  s=>s.messages[4].datasets[0].id=uid(),s=>s.messages[9].id=s.messages[8].id,
                  s=>delete s.messages[1].data.operandProof,s=>s.messages[3].state='stopped']){
                  const altered=structuredClone(c);change(altered)
                  assert.equal(api.previousComposition(altered,catalog,locale,plan),undefined,String(change))
                }
                probeMs+=performance.now()-probeStarted
              }
              if(tampered&&stage===1){
                // A plausible, internally consistent modified sum must
                // fail native attestation and run the fresh requested mean.
                const receipt=c.messages[1].data
                receipt.rows[0][0]='1'
                receipt.investigation.steps[0].rows[0][0]='1'
              }
              const start=performance.now()
              const output=await api.execute(c,locale,{installed:modelFree?[]:[c.model],signal:new AbortController().signal,
                phase(){},delta(){},evidence:data=>Object.assign(answer,data)})
              Object.assign(answer,output)
              if(changed&&stage===1){
                assert.ok(mutated&&checkedProofs===1)
                assert.equal(answer.data,undefined)
                assert.match(answer.content,/changed|reconnect|select/i)
                assert.ok(contact.every(c=>c.op!=='query'))
                return
              }
              if(question===explanation){
                assert.equal(answer.data,undefined)
                assert.equal(answer.objective.phase,'complete')
                assert.deepEqual(answer.objective.steps,['inspect'])
                assert.ok(contact.every(c=>c.op!=='query'&&c.op!=='verify_operands'))
                c.messages.push(answer)
                turns.push({question,answer,contact,ms:performance.now()-start})
                continue
              }
              assert.ok(answer.data?.complete,answer.content)
              assert.equal(answer.objective.phase,'complete')
              if(tampered&&stage===1){
                assert.equal(answer.data.verification.composition,undefined)
                assert.deepEqual(contact.filter(c=>c.op==='verify_operands').map(c=>c.verified),[false])
                assert.equal(contact.filter(c=>c.op==='query').length,1)
                assert.deepEqual(answer.data.rows[0],[String(sizes.reduce((a,b)=>a+b,0)),String(sizes.length)])
              }
              if(question.startsWith('Sum ')||question.startsWith('Count non-null ')){
                assert.equal(answer.data.operandProof?.turn,user.id,JSON.stringify(answer.data))
                assert.match(answer.data.operandProof.token,/^[a-f0-9]{32}$/)
              }
              c.messages.push(answer)
              turns.push({question,answer,contact,ms:performance.now()-start})
            }
            const saved=await request({...common,op:'journal_save',rev:c.rev??0,chat:c})
            assert.ok(saved.rev>0)
          },{...env,SOULDEX_TEST_DOCUMENT_SESSION_MODE:stage?'attach':'create'})
          workflowMs+=performance.now()-sessionStarted
        }
      }finally{
        if(created)await session(corpus,work,async(_owner,_grant,_request,first)=>{
          assert.equal(first.revoked,true)
        },{...env,SOULDEX_TEST_DOCUMENT_SESSION_MODE:'revoke'})
      }
      return {turns,workflowMs:Math.round(workflowMs-probeMs)}
    }
    const fixedRun=await arm('fixed',{control:true}),acquiredRun=await arm('acquired')
    const fixed=fixedRun.turns,acquired=acquiredRun.turns
    for(const [i,turn] of acquired.entries()){
      const other=fixed[i].answer.data,d=turn.answer.data
      if(turn.question==='Average Bytes'||turn.question==='ממוצע Delta'){
        assert.ok(d.verification.composition?.nativeAttestation,JSON.stringify(turn))
        assert.equal(d.verification.operations,0)
        assert.ok(!turn.answer.soulOutcomes?.length)
        assert.equal(d.cached,true);assert.equal(d.sql,'')
        assert.deepEqual(turn.contact.filter(c=>c.op==='verify_operands').map(c=>c.verified),[true])
        assert.equal(turn.contact.filter(c=>c.op==='query').length,0)
        exactMean(d.rows[0][0],other.rows[0][0],other.rows[0][1])
        assert.ok(fixed[i].answer.content.includes('**'+d.rows[0][0]+'**'))
      }else if(turn.question!==explanation){
        assert.deepEqual(d.rows,other.rows)
        assert.equal(d.verification.composition,undefined)
      }
    }
    function totals(turns){
      const contact=turns.flatMap(t=>t.contact)
      const queries=contact.filter(c=>c.op==='query'&&c.cached===false)
      return {fresh:queries.length,population:queries.reduce((n,c)=>n+Number(c.rows),0),
        contacts:contact.length,proofs:contact.filter(c=>c.op==='verify_operands').length,
        contactMs:Math.round(contact.reduce((n,c)=>n+c.ms,0)),elapsedMs:Math.round(turns.reduce((n,t)=>n+t.ms,0))}
    }
    const baseline={...totals(fixed),workflowMs:fixedRun.workflowMs}
    const candidate={...totals(acquired),workflowMs:acquiredRun.workflowMs}
    t.diagnostic(JSON.stringify({baseline,candidate}))
    assert.equal(baseline.fresh,7);assert.equal(candidate.fresh,5)
    assert.equal(baseline.population-candidate.population,10)
    const noModel=await arm('no-model',{modelFree:true})
    const modelFreeMeans=noModel.turns.filter(turn=>turn.question==='Average Bytes'||turn.question==='ממוצע Delta')
    assert.equal(modelFreeMeans.length,3)
    for(const turn of modelFreeMeans){
      const expected=acquired.find(other=>other.question===turn.question)
      assert.deepEqual(turn.answer.data.rows,expected.answer.data.rows)
      assert.equal(turn.answer.data.verification.composition.nativeAttestation,true)
      assert.deepEqual(turn.contact.filter(c=>c.op==='verify_operands').map(c=>c.verified),[true])
      assert.ok(turn.contact.every(c=>c.op!=='query'))
    }
    assert.deepEqual(modelFreeMeans[0].contact.map(c=>c.op),['inspect','verify_operands','list'])
    assert.deepEqual(modelFreeMeans[1].contact.map(c=>c.op),['verify_operands','list'])
    assert.equal(modelFreeMeans[1].answer.data.verification.schemaReused,true)
    const filtered=noModel.turns.find(turn=>turn.question==='Average Bytes where Delta < 0')
    assert.ok(filtered.contact.some(c=>c.op==='query'))
    assert.equal(filtered.answer.data.verification.composition,undefined)
    await arm('tampered',{tampered:true})
    await arm('changed',{changed:true})
  })
