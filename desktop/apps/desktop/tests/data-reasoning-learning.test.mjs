// Opt in with the actual desktop test harness. Only local model proposals
// are scripted; grants, retrieval, verification, and SOUL replay are real.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
async function executor(){
  const bundle=await rolldown({input:'reasoning',platform:'node',plugins:[{
    name:'local',resolveId:id=>id==='reasoning'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
    load(id){
      if(id==='\0app')return ['agent','soulReasoning','dataEvidence'].map(name=>
        'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.reasoningIPC(cmd,args)'
    }}]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=reasoning-learning.mjs').toString('base64'))
}

test('checked evidence recovery records a shadow recommendation and permits a paired candidate replay',
  {skip:!native,timeout:90000},async t=>{
    const api=await executor(),dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-reasoning-')))
    const corpus=join(dir,'files'),values={North:124,South:88,West:71,East:53,Central:40}
    mkdirSync(corpus)
    for(const [name,value] of Object.entries(values))writeFileSync(join(corpus,name+'.txt'),`${name} depot processed ${value} orders.\n`)
    t.after(()=>{rmSync(dir,{recursive:true,force:true});delete globalThis.reasoningIPC})

    function nativeReplay(observation){
      const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
        {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
      return JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
    }
    function propose(depot,turns,modes){
      const prompt=turns.find(turn=>turn.role==='user'&&turn.content.startsWith('Evidence\n'))
      assert.ok(prompt)
      const evidence=JSON.parse(prompt.content.split('\n')[1])
      assert.equal(evidence.passages.length,1)
      assert.equal(evidence.passages[0].text,`${depot} depot processed ${values[depot]} orders.`)
      const selectors=Object.hasOwn(evidence.passages[0],'selector')
      modes.push(selectors?'selectors':'direct')
      // The fixed proposal fixture fails direct review for the first
      // three facts. East tests a changed outcome after a preference.
      const text=selectors?(depot==='East'?'QUOTE 99 1':'QUOTE 1 1'):
        depot==='East'||depot==='Central'?evidence.passages[0].text:`${depot} depot processed 999 orders.`
      return JSON.stringify({findings:[{text,ids:[1]}]})
    }
    async function runProduction(){
      const work=join(dir,'production')
      mkdirSync(work)
      const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],
        {env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work},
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
        const {owner,grant}=await read()
        let c={id:owner,model:'controlled',policy:'auto',datasets:[grant],messages:[],versions:[]}
        const history=[]
        for(const depot of Object.keys(values)){
          const user={role:'user',id:crypto.randomUUID(),localOnly:true,
            content:`How many orders did the ${depot} depot process?`,datasets:[{...grant}]}
          c={...c,messages:[...c.messages,user]}
          const modes=[],packets=[],calls=[],queries=[]
          const answer={id:crypto.randomUUID(),role:'assistant',state:'done',model:c.model}
          globalThis.reasoningIPC=async(cmd,{message:m,observation})=>{
            if(cmd==='context_state'){
              const receipt=nativeReplay(observation)
              packets.push({channels:observation.channels,vote:receipt.states[0]?.vote})
              return receipt
            }
            if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
            if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
            if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
            if(cmd==='infer'&&m.op==='generate'){
              if(m.purpose==='data_plan'){
                const plan={kind:'search',table:'*',join:'',left:'',right:'',group:[],descending:false,
                  sort:'',limit:0,format:'none',terms:depot,filters:[],metrics:[],explain:true}
                return {type:'done',text:JSON.stringify(plan),inputTokens:50,outputTokens:20,truncated:false}
              }
              assert.equal(m.purpose,'data_review')
              return {type:'done',text:propose(depot,m.messages,modes),inputTokens:80,outputTokens:12,truncated:false}
            }
            assert.equal(cmd,'data')
            assert.equal(m.owner,owner)
            assert.deepEqual(m.sources,[grant.id])
            assert.deepEqual(m.versions,[grant.version])
            assert.ok(['list','inspect','query'].includes(m.op))
            if(m.op==='query')queries.push(m.plan)
            broker.stdin.write(JSON.stringify(m)+'\n')
            const frame=await read()
            if(frame.error)throw Error(frame.error)
            return frame.answer
          }
          if(depot==='West'){
            const original=c.messages.at(-2).data
            const never=async()=>{throw Error('an incomparable history must not reach native replay')}
            for(const change of [
              x=>x.messages.at(-3).datasets[0].version='changed-grant',
              x=>x.messages.at(-2).state='stopped',
              x=>x.messages.at(-2).calls=[],
              x=>x.messages.at(-2).data.verification.review.procedure.attempts[1].accepted=2,
              x=>{x.cutoff=Date.now();x.editBoundary=x.messages.length-1}
            ]){
              const variant=structuredClone(c);change(variant)
              const procedure=await api.reasoningProcedure({conversation:variant,locale:'en'},original,user.content,()=>true,Date.now(),never)
              assert.equal(procedure?.decision.mode,'direct')
              assert.equal(procedure?.decision.observations,0)
            }
            for(const receipt of [{...original,cached:true},{...original,limited:true},{...original,complete:false},
              {...original,coverage:{...original.coverage,matchedPassages:2}}]){
              assert.equal(await api.reasoningProcedure({conversation:c,locale:'en'},receipt,user.content,()=>true,Date.now(),never),undefined)
            }
            const incompleteSelector=structuredClone(original)
            incompleteSelector.citations[0].text+=' The result was not approved.'
            let attempts=0,audit
            await api.interpret(incompleteSelector,user.content,async(_,turns)=>{
              attempts++
              assert.doesNotMatch(turns[1].content,/"selector"/u)
              return JSON.stringify({findings:[{text:'Unsupported claim',ids:[1]}]})
            },new AbortController().signal,false,value=>{audit=value},{conversation:c,locale:'en'})
            assert.equal(attempts,1)
            assert.equal(audit.procedure,undefined)
          }
          const output=await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,
            phase(){},delta(){},evidence:data=>Object.assign(answer,data),onCall:call=>calls.push(call)})
          Object.assign(answer,output,{calls})
          c.messages.push(answer)
          assert.equal(answer.data?.plan.kind,'search',answer.content)
          assert.equal(answer.data.complete,true)
          assert.equal(answer.data.cached,false)
          assert.match(answer.content,new RegExp(`${depot} depot processed ${values[depot]} orders\. \\[S1\\]`,'u'))
          assert.doesNotMatch(answer.content,/999|QUOTE 99/)
          assert.equal(queries.length,1)
          history.push({depot,user,modes,packets,answer})
        }
        return history
      }finally{
        broker.stdin.end()
        const [status]=await closed
        assert.equal(status,0)
      }
    }
    const fixed=await runProduction()
    // The actual broker has completed its permission checks. Replay the
    // exact captured native receipts through the production review and
    // verification code with identical proposal functions. No private
    // source grant is copied between conversations or sent to a model.
    async function replayArm(evaluation){
      const c={id:fixed[0].answer.objective.owner,model:'controlled',policy:'auto',datasets:fixed[0].user.datasets,
        messages:[],versions:[]}
      const history=[]
      globalThis.reasoningIPC=async(cmd,{observation})=>{assert.equal(cmd,'context_state');return nativeReplay(observation)}
      for(const turn of fixed){
        c.messages.push(turn.user)
        const d=structuredClone(turn.answer.data),modes=[]
        delete d.verification.review
        delete d.fallback
        const calls=turn.answer.calls.filter(call=>call.purpose!=='data_review')
        const content=await api.interpret(d,turn.user.content,async(purpose,prompt)=>{
          assert.equal(purpose,'data_review')
          calls.push({purpose,status:'done',wallMs:1,inputTokens:80,outputTokens:12,truncated:false})
          return propose(turn.depot,prompt,modes)
        },new AbortController().signal,false,audit=>{d.verification.review=audit},{conversation:c,locale:'en',evaluation})
        if(d.verification.review.rejected)d.fallback=true
        assert.equal(content,`${turn.depot} depot processed ${values[turn.depot]} orders. [S1]`)
        assert.deepEqual(d.verification.review.bindings,turn.answer.data.verification.review.bindings)
        const answer={...turn.answer,content,data:d,calls}
        c.messages.push(answer)
        history.push({modes,answer})
      }
      return history
    }
    const acquired=await replayArm('candidate'),selectorFirst=await replayArm('selector-first')
    for(const turn of fixed.slice(0,2)){
      assert.deepEqual(turn.modes,['direct','selectors'])
      const procedure=turn.answer.data.verification.review.procedure
      assert.deepEqual(procedure.attempts,[{mode:'direct',accepted:0,rejected:1},{mode:'selectors',accepted:1,rejected:0}])
      assert.equal(turn.answer.data.fallback,true)
    }
    assert.deepEqual(acquired[2].modes,['selectors'])
    assert.deepEqual(fixed[2].modes,['direct','selectors'])
    const learned=fixed[2].answer.data.verification.review.procedure.decision
    assert.equal(learned.mode,'direct')
    assert.equal(learned.recommended,'selectors')
    assert.equal(learned.vote,21/64)
    assert.equal(learned.linear,learned.vote)
    assert.equal(learned.latestTwo,true)
    assert.equal(learned.contacts,4)
    assert.deepEqual(acquired[2].answer.data.verification.review.bindings,fixed[2].answer.data.verification.review.bindings)
    assert.deepEqual(acquired[3].modes,['selectors','direct'])
    assert.deepEqual(acquired[4].modes,['direct'])
    assert.equal(acquired[4].answer.data.verification.review.procedure.decision.latestTwo,false)
    assert.deepEqual(fixed[3].modes,['direct'])
    assert.deepEqual(fixed[4].modes,['direct'])
    assert.equal(acquired.reduce((n,turn)=>n+turn.modes.length,0),8)
    assert.equal(fixed.reduce((n,turn)=>n+turn.modes.length,0),8)
    assert.equal(selectorFirst.reduce((n,turn)=>n+turn.modes.length,0),6)
  })
