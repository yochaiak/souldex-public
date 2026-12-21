// The source corpus contains measured local repository file counts. The
// data broker, lexical worker, SOUL replay, verifier and chat executor are
// real. Only the initial and fallback planner proposals are controlled.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,realpathSync,mkdirSync,readdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
const source=join(root,'apps/desktop/src/chat')
const uid=()=>crypto.randomUUID().replaceAll('-','')

async function engine(evaluation){
  const bundle=await rolldown({input:'search',platform:'node',plugins:[{
    name:'identifier-native',resolveId(id,importer){
      if(id==='search')return '\0app'
      if(id==='@tauri-apps/api/core')return '\0ipc'
      if(id==='./soulSearch'&&importer?.endsWith('/dataTurn.ts'))return '\0policy'
    },load(id){
      if(id==='\0app')return ['agent','soulSearch','dataEvidence'].map(name=>
        'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{}; export const invoke=(cmd,args)=>globalThis.identifierIPC(cmd,args)'
      if(id==='\0policy')return 'export {identifierTerms,searchCoverage} from '+JSON.stringify(join(source,'soulSearch.ts'))+';'+
        'import {searchProcedure as original} from '+JSON.stringify(join(source,'soulSearch.ts'))+';'+
        'export const searchProcedure=(c,d,l,w)=>original(c,d,l,w,'+JSON.stringify(evaluation)+')'
    }}]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=identifier-'+evaluation+'.mjs').toString('base64'))
}

function files(path,filter){
  return readdirSync(join(root,path),{recursive:true,withFileTypes:true}).filter(f=>f.isFile()&&filter(f.name)).length
}
const plan=terms=>({kind:'search',table:'*',join:'',left:'',right:'',group:[],descending:false,
  sort:'',limit:0,format:'none',terms,filters:[],metrics:[],explain:true})

test('exact identifier grammar excludes ambiguous and literal requests',async()=>{
  const api=await engine('fixed')
  assert.deepEqual(api.identifierTerms('What is rustModules?'),{identifier:'rustModules',split:'rust modules'})
  for(const q of ['What is rust_modules?','What is RustModules?','What is rustHTTP?','What is rustModules and cssStylesheets?',
    'What is rustModules in 2025?','What is "rustModules"?','What is rustModules at least?','What is rustModules2?'])
    assert.equal(api.identifierTerms(q),undefined,q)
})

test('checked lexical recovery is evaluated on complete native retrieval sequences',
  {skip:!native,timeout:120000},async t=>{
    const home=realpathSync(mkdtempSync(join(tmpdir(),'souldex-identifier-'))),corpus=join(home,'files')
    mkdirSync(corpus,{mode:0o700})
    const facts=[
      ['pythonScripts','Python scripts','python scripts',files('apps/desktop/scripts',n=>n.endsWith('.py'))],
      ['rustModules','Rust modules','rust modules',files('apps/desktop/src-tauri/src/studio',n=>n.endsWith('.rs'))],
      ['typescriptComponents','TypeScript components','typescript components',files('apps/desktop/src/chat',n=>n.endsWith('.tsx'))],
      ['dataFiles','Data files','data',files('apps/desktop/scripts',n=>n.startsWith('data_')&&n.endsWith('.py'))],
      ['markdownGuides','Markdown guides','markdown guides',files('docs',n=>n.endsWith('.md'))],
      ['cssStylesheets','CSS stylesheets','css stylesheets',files('apps/desktop/src/chat',n=>n.endsWith('.css'))],
      ['javascriptTests','JavaScript tests','javascript tests',files('apps/desktop/tests',n=>n.endsWith('.mjs'))]
    ].map(([identifier,subject,alternate,value])=>({identifier,subject,alternate,value,text:`${subject} totaled ${value} files.`}))
    for(const [i,fact] of facts.entries())writeFileSync(join(corpus,`measurement-${i+1}.txt`),fact.text+'\n')
    const tasks=[...facts,{identifier:'unknownMetric',alternate:'unlisted',absent:true}]
    t.after(()=>{rmSync(home,{recursive:true,force:true});delete globalThis.identifierIPC})
    async function arm(evaluation){
      const api=await engine(evaluation),work=join(home,evaluation)
      mkdirSync(work,{mode:0o700})
      const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],
        {env:{...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work},
          stdio:['pipe','pipe','inherit']})
      const closed=once(broker,'close')
      const lines=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
      async function read(){
        for(;;){
          const {done,value}=await lines.next()
          assert.ok(!done,'native session closed')
          const line=value.match(/SD_RESULT=(.*)/)?.[1]
          if(line)return JSON.parse(line)
        }
      }
      try{
        const {owner,grant}=await read()
        const history=[]
        let c={id:owner,model:'controlled',policy:'auto',datasets:[grant],messages:[],versions:[]}
        for(const fact of tasks){
          const q={role:'user',id:uid(),localOnly:true,content:`What is ${fact.identifier}?`,datasets:[{...grant}]}
          c={...c,messages:[...c.messages,q]}
          const answer={id:uid(),role:'assistant',state:'done',model:c.model}
          const calls=[],planners=[],queries=[],contacts=[]
          let initialReceipt
          const pending={...c,messages:[...c.messages]}
          globalThis.identifierIPC=async(cmd,{message:m,observation})=>{
            if(cmd==='context_state'){
              const raw=execFileSync(native,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
                {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
              const result=JSON.parse(raw.match(/SOUL_RESULT=(.*)/)[1])
              return result
            }
            if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
            if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{data:true,soul:true}}
            if(cmd==='infer'&&m.op==='models')return {models:[c.model]}
            if(cmd==='infer'&&m.op==='generate'){
              assert.equal(m.purpose,'data_plan','the exact source statement should require no model review')
              const fallback=m.messages.some(x=>x.content.includes('Reformulate a local document search'))
              planners.push(fallback?'reformulate':'initial')
              return {type:'done',text:JSON.stringify(plan(fallback?fact.alternate:fact.identifier)),inputTokens:80,outputTokens:35,truncated:false}
            }
            assert.equal(cmd,'data')
            assert.equal(m.owner,owner)
            assert.deepEqual(m.sources,[grant.id]);assert.deepEqual(m.versions,[grant.version])
            assert.ok(['list','inspect','query'].includes(m.op))
            const started=performance.now()
            broker.stdin.write(JSON.stringify(m)+'\n')
            const frame=await read()
            if(frame.error)throw Error(frame.error)
            contacts.push({op:m.op,ms:performance.now()-started})
            if(m.op==='query'){
              if(!queries.length)initialReceipt=frame.answer
              queries.push({terms:m.plan.terms,matched:frame.answer.matched,cached:frame.answer.cached})
            }
            return frame.answer
          }
          const started=performance.now()
          const result=await api.execute(c,'en',{installed:[c.model],signal:new AbortController().signal,
            phase(){},delta(){},evidence:data=>Object.assign(answer,data),onCall:call=>calls.push(call)})
          Object.assign(answer,result,{calls})
          c.messages.push(answer)
          assert.equal(answer.data?.complete,true,answer.content)
          assert.equal(answer.objective.phase,'complete')
          if(fact.absent){
            assert.equal(answer.data.matched,'0')
            assert.equal(answer.data.citations.length,0)
            assert.deepEqual(answer.data.verification.review,{accepted:0,rejected:0,attempts:0,bindings:[]})
            assert.match(answer.content,/no matching evidence/i)
          }else{
            assert.equal(answer.data.matched,'1')
            assert.equal(answer.data.citations.length,1)
            assert.equal(answer.data.citations[0].text.trim(),fact.text)
            assert.ok(answer.content.includes(fact.text+' [S1]'),answer.content)
            assert.deepEqual(answer.data.verification.review,{accepted:1,rejected:0,attempts:0,bindings:[{kind:'passage',passage:1,claim:1}]})
          }
          const procedure=answer.data.verification.searchRetry.procedure
          assert.ok(procedure,JSON.stringify(answer.data))
          assert.equal(procedure.turn,q.id)
          assert.equal(queries[0].matched,'0')
          assert.equal(planners.length,procedure.reformulated?2:1)
          assert.equal(answer.data.verification.operations,queries.length)
          history.push({fact,answer,procedure,queries,planners,contacts,pending,initialReceipt,ms:performance.now()-started})
        }
        return {history,current:c}
      }finally{
        broker.stdin.end()
        const [status]=await closed
        assert.equal(status,0)
      }
    }
    const direct=(await arm('model')).history,fixed=(await arm('fixed')).history,adaptiveRun=await arm('native')
    const adaptive=adaptiveRun.history
    for(const [i,turn] of fixed.entries()){
      const absent=turn.fact.absent===true
      assert.deepEqual(turn.answer.data.citations,direct[i].answer.data.citations.map(x=>({...x,id:turn.answer.data.citations[0].id})))
      assert.equal(turn.procedure.decision.mode,'split')
      assert.equal(turn.procedure.reformulated,i===3||absent)
      assert.equal(turn.queries.length,i===3||absent?3:2)
      if(!absent)assert.equal(adaptive[i].answer.data.citations[0].text.trim(),turn.fact.text)
      else assert.equal(adaptive[i].answer.data.matched,'0')
    }
    assert.equal(adaptive[2].procedure.decision.vote,21/64)
    assert.equal(adaptive[2].procedure.decision.mode,'split')
    assert.equal(adaptive[3].procedure.probe.matched,'7')
    assert.equal(adaptive[3].procedure.reformulated,true)
    assert.equal(adaptive[4].procedure.decision.mode,'model')
    assert.equal(adaptive[4].procedure.decision.observations,4)
    // A tampered history must never reach replay with a complete
    // supporting sequence, including copied grant and review fields.
    const api=await engine('native'),trial=adaptive[2]
    let invalidReplays=0
    const noReplay=()=>{invalidReplays++;throw Error('invalid history reached SOUL')}
    for(const change of [
      c=>c.messages[2].datasets[0].id=uid(),
      c=>c.messages[3].data.cached=true,
      c=>c.messages[3].data.verification.review.rejected=1,
      c=>c.messages[3].data.verification.searchRetry.procedure.initial.matchedPassages=1,
      c=>c.messages[3].data.verification.searchRetry.alternate.terms='other',
      c=>c.messages[3].calls=[],
      c=>c.messages[3].state='stopped',
      c=>c.messages[3].objective.phase='partial',
      c=>c.editBoundary=c.messages.length-1
    ]){
      const altered=structuredClone(trial.pending);change(altered)
      const result=await api.searchProcedure(altered,trial.initialReceipt,'en',api.identifierWitness,'native',Date.now(),noReplay)
      assert.equal(result?.decision.recommended,'model',String(change))
      assert.equal(result?.decision.contacts,0)
    }
    const changed=structuredClone(adaptive[4].pending)
    changed.messages.at(-2).data.verification.searchRetry.procedure.probe.matchedPassages=0
    const rejected=await api.searchProcedure(changed,adaptive[4].initialReceipt,'en',api.identifierWitness,'native',Date.now(),noReplay)
    assert.equal(rejected.decision.observations,0)
    const current=adaptiveRun.current,next={id:uid(),role:'user',content:'What is pythonScripts?',datasets:current.datasets}
    const afterMissing=await api.searchProcedure({...current,messages:[...current.messages,next]},adaptive[0].initialReceipt,
      'en',api.identifierWitness,'native',Date.now(),noReplay)
    assert.equal(afterMissing.decision.observations,0)
    assert.equal(invalidReplays,0)
    for(const turn of adaptive){
      const decision=turn.procedure.decision
      const recent=decision.latestTwo?'split':'model'
      const linear=decision.latestTwo&&decision.linear>.25?'split':'model'
      assert.equal(decision.mode,recent,'latest-two control')
      assert.equal(decision.mode,linear,'linear recurrence control')
    }
    function cost(history){
      return {planCalls:history.reduce((n,t)=>n+t.planners.length,0),queries:history.reduce((n,t)=>n+t.queries.length,0),
        fresh:history.reduce((n,t)=>n+t.queries.filter(q=>q.cached===false).length,0),
        nativeMs:Math.round(history.flatMap(t=>t.contacts).reduce((n,c)=>n+c.ms,0)),
        contacts:history.reduce((n,t)=>n+t.procedure.decision.contacts,0),
        elapsedMs:Math.round(history.reduce((n,t)=>n+t.ms,0))}
    }
    const a=cost(direct),b=cost(fixed),c=cost(adaptive)
    t.diagnostic(JSON.stringify({direct:a,fixed:b,adaptive:c}))
    assert.equal(a.planCalls,16);assert.equal(b.planCalls,10);assert.equal(c.planCalls,14)
    assert.equal(a.queries,16);assert.equal(b.queries,18);assert.equal(c.queries,18)
  })
