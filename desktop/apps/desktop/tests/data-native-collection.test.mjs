// Opt-in only. The ignored Rust session selects a completed directory,
// runs the native grant broker and revokes the grant when stdin closes.
// A marked persistent QA session uses create/attach/revoke instead. Select
// one cold benchmark when creating a checkpoint. On attach the separate
// resumed-index test verifies the recovered evidence without cold claims.
// No document names, search terms or source excerpts belong in test logs.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const binary=process.env.SOULDEX_DATA_TEST_BINARY
const counts=process.env.SOULDEX_TEST_COUNTS
const distribution=process.env.SOULDEX_TEST_FREQUENCY
const persistent=!!process.env.SOULDEX_TEST_DOCUMENT_SESSION
const qaMode=persistent?process.env.SOULDEX_TEST_DOCUMENT_SESSION_MODE:undefined
if(persistent)assert.ok(['create','attach','revoke'].includes(qaMode),'Select a QA session mode')
const coldMode=!persistent||qaMode==='create'
const enabled=coldMode&&binary&&counts&&process.env.SOULDEX_TEST_DOCUMENT_DIR&&process.env.SOULDEX_TEST_DOCUMENT_WORK
// Adds the production executor, outcome checks and native SOUL replay. The
// same Rust test binary must contain both ignored entry points.
const adapt=process.env.SOULDEX_TEST_COLLECTION_SOUL==='1'

async function desktop(direct=false){
  const source=name=>fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url))
  const bundle=await rolldown({
    input:adapt&&!direct?'collection-executor':source('dataTurn'),platform:'node',
    plugins:[{name:'local-native-session',
      resolveId:id=>id==='@tauri-apps/api/core'?'\0native':id==='collection-executor'?'\0executor':undefined,
      load(id){
        if(id==='\0native')return 'export class Channel{}; export const invoke=(cmd,{message,observation})=>globalThis.nativeCollection(cmd,message,observation)'
        if(id==='\0executor')return ['agent','dataPolicy','soulPolicy'].map(name=>
          'export * from '+JSON.stringify(source(name))).join('\n')
      }
    }]
  })
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=collection.mjs').toString('base64'))
}

function replay(observation){
  const text=execFileSync(binary,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
    input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:10000})
  const frame=text.match(/SOUL_RESULT=(.*)/)
  assert.ok(frame,'Missing native SOUL test driver')
  const result=JSON.parse(frame[1])
  assert.equal(result.ok,true)
  assert.equal(result.contacts,2*observation.channels.reduce((n,row)=>n+row.length,0))
  return result
}

function session(mode=qaMode){
  const env={...process.env}
  if(mode)env.SOULDEX_TEST_DOCUMENT_SESSION_MODE=mode
  if(mode==='revoke')delete env.SOULDEX_TEST_DOCUMENT_DIR
  const child=spawn(binary,['--ignored','--exact','studio::data::tests::local_collection_session',
    '--nocapture','--test-threads=1'],{stdio:['pipe','pipe','ignore'],env})
  const exited=new Promise(resolve=>{
    child.once('error',()=>resolve(-1))
    child.once('close',code=>resolve(code))
  })
  child.stdin.on('error',()=>{}) // EOF is checked on the response stream.
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(){
    while(true){
      const {done,value}=await lines.next()
      if(done)throw Error('Native session ended before sending a result')
      // The libtest harness may prepend its test name to the first line.
      const index=value.indexOf('SD_RESULT=')
      if(index<0)continue
      let frame
      try{frame=JSON.parse(value.slice(index+10))}catch{throw Error('Invalid native result frame')}
      if(frame.error)throw Error(/^data_[a-z_]+$/.test(frame.error)?frame.error:'Native operation failed')
      return frame
    }
  }
  return {read,async invoke(message,timing){
    child.stdin.write(JSON.stringify(message)+'\n')
    const frame=await read()
    assert.ok(Object.hasOwn(frame,'answer'))
    if(Number.isSafeInteger(frame.nativeMs))timing[message.op]=frame.nativeMs
    return frame.answer
  },async close(){
    child.stdin.end()
    assert.equal(await exited,0,'Native grant session close failed')
  }}
}

// The native checkpoint fingerprint seals the original grant, source stamp,
// home and work identities. Do not measure an old ephemeral test binary as
// if it had actually restored a durable index.
function checkedCheckpoint({grant,owner,checkpoint},mode){
  if(!mode)return
  assert.ok(checkpoint&&grant&&owner)
  assert.match(checkpoint.binding,/^[a-f0-9]{64}$/)
  assert.deepEqual(checkpoint,{mode,binding:checkpoint.binding,sources:[grant.id],versions:[grant.version]})
  return {owner,...checkpoint}
}

async function revokeCheckpoint(seal){
  const native=session('revoke')
  try{
    const frame=await native.read()
    assert.equal(frame.revoked,true)
    assert.match(frame.checkpoint?.binding,/^[a-f0-9]{64}$/)
    assert.equal(frame.checkpoint.mode,'revoke')
    assert.equal(frame.sources?.length,1)
    assert.equal(frame.versions?.length,1)
    assert.match(frame.sources[0],/^[a-f0-9]{32}$/)
    assert.match(frame.versions[0],/^[a-f0-9]{64}$/)
    assert.deepEqual(frame.checkpoint.sources,frame.sources)
    assert.deepEqual(frame.checkpoint.versions,frame.versions)
    if(seal){
      assert.equal(frame.owner,seal.owner)
      assert.deepEqual(frame.checkpoint,{mode:'revoke',binding:seal.binding,sources:seal.sources,versions:seal.versions})
    }
    console.log(JSON.stringify({phase:'qa-session-revoked',binding:frame.checkpoint.binding}))
  }finally{await native.close()}
}

const words=text=>' '+(text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
  .match(/[\p{L}\p{N}]+/gu)??[]).join(' ')+' '

function checkCitations(d,content,phrases,intersection){
  const groups=new Map(),needles=phrases.map(words)
  assert.ok(d.citations.length<=48)
  for(const c of d.citations){
    assert.ok(/^t\d+$/.test(c.id)&&Number(c.id.slice(1))<d.coverage.documents&&c.name&&c.location&&c.text)
    const present=groups.get(c.id)??new Set()
    const tokens=words(c.text)
    for(const needle of needles)if(tokens.includes(needle))present.add(needle)
    groups.set(c.id,present)
  }
  assert.equal(groups.size,d.coverage.representedDocuments)
  assert.equal(groups.size>0,d.coverage.matchedDocuments>0)
  for(const hits of groups.values())assert.ok(intersection?hits.size===2:hits.size>0)
  const links=[...content.matchAll(/\[S(\d+)\]/g)]
  assert.equal(links.length>0,groups.size>0)
  for(const link of links)assert.ok(d.citations[Number(link[1])-1])
}

test('native document selection and bilingual verified search across a restored conversation',
  {skip:!enabled&&'requires a Rust test binary, authorized source, working directory and independent counts'},async()=>{
    const {documents,passages,phrases,expected,errors}=JSON.parse(readFileSync(counts,'utf8'))
    assert.equal(errors,0)
    assert.equal(phrases.length,2)
    const {analyzeData,execute,dataRecommendation,dataMemoryPulse,toolHistory}=await desktop()
    const native=session()
    let seal,graded=false
    try{
      const ready=await native.read(),{grant,owner}=ready
      seal=checkedCheckpoint(ready,qaMode)
      assert.ok(grant&&owner&&grant.version&&!grant.skipped)
      assert.equal(grant.files,documents)
      let state={id:owner,datasets:[grant],messages:[],policy:'auto',versions:[]}
      let calls=[],failure,timing={},requested
      const replays=[],verified=[],unexpected=new Set()
      globalThis.nativeCollection=async(cmd,message,observation)=>{
        if(adapt&&cmd==='context_state'){
          const result=replay(observation)
          replays.push({observation,result})
          return result
        }
        if(cmd!=='data')unexpected.add(cmd)
        assert.equal(cmd,'data')
        assert.ok(['query','inspect','list'].includes(message.op))
        assert.ok(message.owner===owner&&message.sources.length===1&&message.sources[0]===grant.id&&
          message.versions.length===1&&message.versions[0]===grant.version)
        calls.push(message.op)
        if(message.op==='query')requested={threads:message.threads,batch:message.batch,passages:message.passages}
        try{return await native.invoke(message,timing)}catch(error){failure=error;throw error}
      }
      const user=content=>({role:'user',id:crypto.randomUUID(),content,datasets:state.datasets,localOnly:true})
      async function ask(phase,question,locale,intersection=false,single){
        calls=[]
        timing={}
        failure=undefined
        requested=undefined
        const turn=user(question)
        state.messages.push(turn)
        const saved={role:'assistant',id:crypto.randomUUID(),state:'done'}
        let advice,control,measurement
        if(adapt){
          assert.equal(state.model,undefined)
          // Check eligibility on the production journal after round-tripping
          // the messages. The first scan and cache hits cannot add evidence.
          assert.deepEqual(toolHistory(state).filter(e=>e.tool==='data').map(e=>e.turn),verified)
          const before=replays.length
          control=await dataRecommendation({...state,messages:[turn]},grant.version,'search')
          assert.deepEqual(await dataRecommendation({...state,policy:'off'},grant.version,'search'),control)
          assert.equal(replays.length,before)
          advice=await dataRecommendation(state,grant.version,'search')
          if(!verified.length){
            assert.deepEqual(advice,control)
            assert.equal(replays.length,before)
          }
          if(phase==='advised'){
            assert.equal(verified.length,2)
            const pair=[state.messages.at(-4).data,state.messages.at(-2).data]
            assert.ok(pair.every(d=>d.peakBytes>0&&d.executionBudget))
            const constrained=pair.some(d=>d.executionBudget.constrained)
            assert.equal(advice.reuseSchema,false)
            if(constrained||pair.some(d=>dataMemoryPulse(d)!==8)){
              assert.equal(replays.length,before)
              const expected=dataMemoryPulse(pair[1])===-8?{threads:1,batch:8192,passages:8}:control.budget
              assert.deepEqual(advice.budget,expected)
            }else{
              assert.equal(replays.length,before+1)
              const {observation,result}=replays.at(-1)
              assert.deepEqual(observation.channels,[[8,8]])
              const vote=result.states[0].vote
              assert.ok(vote>.25&&vote<=.5)
              assert.ok(advice.budget.threads>control.budget.threads&&advice.budget.batch>control.budget.batch)
              measurement={control,advice,constrained,vote,contacts:result.contacts,backend:result.backend}
            }
          }
        }
        const priorReplays=replays.length,start=performance.now()
        const signal=new AbortController().signal
        const answer=adapt?await execute(state,locale,{signal,phase(){},delta(){},
          evidence:record=>Object.assign(saved,record)}):await analyzeData(state,locale,{signal,
          phase(){},ui:(en,he)=>locale==='he'?he:en,hasModel:false,call:()=>assert.fail('Unexpected inference')})
        const wallMs=Math.round(performance.now()-start)
        const d=answer.data
        if(!d&&failure)throw failure
        assert.ok(d&&d.complete&&!d.approximate&&!d.fallback&&d.version===grant.version,phase+' receipt integrity')
        if(adapt){
          assert.equal(unexpected.size,0,'Only data and native SOUL replay are expected')
          assert.deepEqual(requested,advice.budget)
          assert.equal(saved.objective?.phase,'complete')
          assert.deepEqual(saved.objective.completed,['data'])
          assert.equal(saved.objective.observations,verified.length)
          assert.equal(answer.inputTokens+answer.outputTokens,0)
          if(!d.cached){
            const grant=d.executionBudget
            assert.ok(grant&&grant.threads>0&&grant.threads<=requested.threads&&
              grant.batch>0&&grant.batch<=requested.batch)
            if(!grant.constrained){
              assert.equal(grant.threads,requested.threads)
              assert.equal(grant.batch,requested.batch)
            }
          }
          if(!d.cached&&d.indexedFiles===0){
            assert.equal(saved.soulOutcomes?.find(e=>e.tool==='data')?.status,'verified')
            verified.push(turn.id)
          }
          if(measurement)assert.ok(replays.slice(priorReplays).some(({result})=>
            result.contacts===measurement.contacts&&result.states[0].vote===measurement.vote))
        }
        assert.deepEqual(calls.filter(op=>op!=='inspect'),['query','list'])
        assert.equal(d.verification.operations,1)
        if(documents>=256)assert.equal(d.manifestRead,!d.cached)
        assert.ok(d.verification.identities>=(intersection||single!==undefined?2:5))
        assert.equal(d.coverage.documents,documents)
        assert.equal(d.coverage.passages,passages)
        const union=expected.left+expected.right-expected.both
        const individual=single===0?expected.left:expected.right
        assert.equal(d.coverage.matchedDocuments,single!==undefined?individual:intersection?expected.both:union)
        if(intersection||single!==undefined)assert.ok(!d.overlap)
        else{
          assert.deepEqual(d.phraseDocuments,[expected.left,expected.right])
          for(const k of ['left','right','both','leftOnly','rightOnly'])assert.equal(d.overlap[k],expected[k])
        }
        const label=single!==undefined?'Matching documents':intersection?'Documents containing both phrases':locale==='he'?'שני הביטויים יחד':'Both phrases'
        const n=new Intl.NumberFormat(locale==='he'?'he-IL':'en-US').format(single!==undefined?individual:expected.both)
        assert.ok(answer.content.includes(label+' · **'+n+'**'),phase+' localized total')
        checkCitations(d,answer.content,single!==undefined?[phrases[single]]:phrases,intersection)
        state.messages.push({...saved,...answer})
        if(measurement)console.log(JSON.stringify({phase:'native-advice',...measurement,requested,applied:d.executionBudget}))
        console.log(JSON.stringify({phase,documents,passages,wallMs,nativeMs:timing,indexed:d.indexedFiles,cached:d.cached,
          peakBytes:d.peakBytes,indexBytes:d.indexBytes,ingestMs:d.ingestMs,workerMs:d.elapsedMs,
          matches:d.coverage.matchedDocuments,represented:d.coverage.representedDocuments,
          citations:d.citations.length,checks:d.verification.identities}))
        return d
      }
      const [a,b]=phrases.map(p=>'"'+p+'"')
      const question='Compare how many documents mention '+a+' and '+b+'?'
      const first=await ask('initial',question,'en')
      state=JSON.parse(JSON.stringify(state))
      const restored=await ask('restored','השווה בכמה מסמכים מופיע '+a+' לעומת '+b,'he')
      const repeat=await ask('repeat',question,'en')
      for(const d of [restored,repeat]){
        assert.ok(d.cached&&d.indexedFiles===0)
        assert.ok(JSON.stringify(d.citations)===JSON.stringify(first.citations),'Stable cached citations')
      }
      const both=await ask('intersection','Which documents mention both '+a+' and '+b+'?','en',true)
      assert.equal(both.indexedFiles,0)
      if(adapt){
        assert.equal(first.indexedFiles,documents)
        assert.equal(both.cached,false)
        const left=await ask('first-phrase','Which documents mention '+a+'?','en',false,0)
        assert.equal(left.cached,false)
        state=JSON.parse(JSON.stringify(state))
        const right=await ask('advised','Which documents mention '+b+'?','en',false,1)
        assert.equal(right.cached,false)
        assert.equal(right.indexedFiles,0)
        const barrier=await ask('cache-barrier',question,'en')
        assert.equal(barrier.cached,true)
        const next=user('Which documents mention '+a+'?')
        const read=messages=>dataRecommendation({...state,messages},grant.version,'search')
        const before=replays.length
        assert.deepEqual(await read([...state.messages,next]),await read([next]))
        assert.equal(replays.length,before,'A cached answer must break the contiguous query history')
      }
      graded=true
    }finally{
      delete globalThis.nativeCollection
      await native.close()
      if(graded&&seal)await revokeCheckpoint(seal)
    }
  })

// Exercise the statistics path against independent passage counts. The
// first request must not build an index. The second builds it exactly once.
// Two verified uncached searches then supply real advice to a broader scan.
test('native file inventory, indexed coverage and adaptive multi-phrase counts across a restored turn',
  {skip:!(coldMode&&adapt&&binary&&distribution&&process.env.SOULDEX_TEST_DOCUMENT_DIR&&
    process.env.SOULDEX_TEST_DOCUMENT_WORK)&&'requires an independent document frequency reference'},async()=>{
    const x=JSON.parse(readFileSync(distribution,'utf8'))
    assert.ok(x.complete&&!x.errors&&x.phrases.length>=3&&x.histogram.length===x.phrases.length+1)
    const {execute}=await desktop()
    const native=session()
    let seal,graded=false
    try{
      const ready=await native.read(),{grant,owner}=ready
      seal=checkedCheckpoint(ready,qaMode)
      assert.equal(grant.files,x.documents)
      let state={id:owner,datasets:[grant],messages:[],policy:'auto',versions:[]}
      let calls=[],votes=[],request
      globalThis.nativeCollection=async(cmd,message,observation)=>{
        if(cmd==='context_state'){
          votes.push(observation)
          return replay(observation)
        }
        assert.equal(cmd,'data')
        assert.equal(message.owner,owner)
        assert.deepEqual(message.sources,[grant.id])
        assert.deepEqual(message.versions,[grant.version])
        calls.push(message.op)
        if(message.op==='query')request=message
        return native.invoke(message,{})
      }
      async function run(phase,content,locale='en'){
        state.messages.push({role:'user',id:crypto.randomUUID(),datasets:state.datasets,localOnly:true,content})
        calls=[];votes=[];request=undefined
        const start=performance.now()
        const saved={role:'assistant',state:'done',id:crypto.randomUUID()}
        const result=await execute(state,locale,{signal:new AbortController().signal,phase(){},delta(){},
          evidence:record=>Object.assign(saved,record)})
        const ms=Math.round(performance.now()-start)
        const d=result.data
        assert.ok(d?.complete&&!d.fallback&&!d.approximate&&d.version===grant.version,phase+' verified result')
        assert.equal(result.inputTokens+result.outputTokens,0)
        assert.deepEqual(calls,['query','list'])
        assert.equal(d.verification.operations,1)
        if(d.plan.inventory==='files'){
          assert.equal(d.manifestOnly,true)
          assert.equal(d.peakBytes,0)
          assert.equal(d.executionBudget,undefined)
          assert.ok(!saved.soulOutcomes?.some(e=>e.tool==='data'))
        }else if(x.documents>=256){
          assert.equal(d.manifestRead,!d.cached)
        }
        state.messages.push({...saved,...result})
        console.log(JSON.stringify({phase,ms,cached:d.cached,files:d.indexedFiles,peak:d.peakBytes,
          worker:d.elapsedMs,index:d.indexBytes,threads:d.executionBudget?.threads,
          readers:d.cached?0:d.frequency?.readers,checks:d.verification.identities}))
        return result
      }
      const inventory=await run('files','How many files are attached?')
      assert.equal(inventory.data.total,String(x.documents))
      assert.equal(inventory.data.indexedFiles,undefined)
      const type=Object.keys(grant.formats)[0]
      const totals=await run('format','How many .'+type+' files are there?')
      assert.deepEqual(totals.data.fileQuestion,{metric:'count',formats:[type]})
      assert.ok(totals.content.includes(new Intl.NumberFormat('en-US').format(grant.formats[type])))
      state=JSON.parse(JSON.stringify(state))
      const size=await run('format-size','ומה הגודל שלהם?','he')
      assert.deepEqual(size.data.fileQuestion,{metric:'size',formats:[type]})
      assert.ok(size.content.includes(new Intl.NumberFormat('he-IL').format(grant.formatBytes[type])))
      const overview=await run('coverage','כמה מסמכים זמינים לחיפוש?','he')
      const stats=overview.data.documentStats
      assert.equal(stats.readable,x.documents)
      assert.equal(stats.passages,x.passages)
      assert.equal(stats.sections,x.sections)
      assert.equal(overview.data.indexedFiles,x.documents)
      assert.ok(overview.content.includes('מסמכים זמינים לחיפוש'))
      const terms=x.phrases.map(p=>'"'+p+'"')
      for(let i=0;i<2;i++){
        const one=await run('term-'+i,'How many documents mention '+terms[i]+'?')
        assert.equal(one.data.frequency.counts[0],x.counts[i])
        assert.equal(one.data.indexedFiles,0)
      }
      const prompt='How many documents mention at least two of these phrases: '+terms.join(', ')+'?'
      const freq=await run('distribution',prompt)
      const d=freq.data
      assert.deepEqual(d.rows,x.histogram.map((n,i)=>[String(i),String(n)]))
      assert.deepEqual(d.frequency.counts,x.counts)
      assert.deepEqual(d.frequency.byMatches,x.byMatches)
      assert.equal(d.coverage.matchedPassages,x.matches)
      assert.equal(d.coverage.matchedDocuments,x.documents-x.histogram[0])
      assert.ok(freq.content.includes(new Intl.NumberFormat('en-US').format(x.histogram.slice(2).reduce((a,b)=>a+b,0))))
      assert.equal(d.indexedFiles,0)
      assert.equal(d.cached,false)
      assert.ok(votes.some(o=>o.channels?.some(row=>row.length===2&&row.every(n=>n===8))))
      assert.ok(d.executionBudget.threads<=request.threads)
      if(x.matches>=32768)assert.equal(d.frequency.readers,Math.min(terms.length,d.executionBudget.threads))
      assert.equal(!!d.verification.parallelRead,d.frequency.readers>2&&!d.executionBudget.constrained)
      state=JSON.parse(JSON.stringify(state))
      const next=await run('follow-up','ומה לגבי כולם?','he')
      assert.equal(next.data.cached,true)
      assert.ok(next.content.includes('כל הביטויים')&&next.content.includes(
        new Intl.NumberFormat('he-IL').format(x.histogram.at(-1))))
      assert.deepEqual(next.data.citations,d.citations)
      assert.equal(next.data.verification.parallelRead,undefined)
      const exclusive=await run('exclusive','How many documents mention '+terms[0]+' but none of the others?')
      assert.equal(exclusive.data.cached,true)
      assert.ok(exclusive.content.includes('**'+new Intl.NumberFormat('en-US').format(x.byMatches[0][0])+' / '))
      graded=true
    }finally{
      delete globalThis.nativeCollection
      await native.close()
      if(graded&&seal)await revokeCheckpoint(seal)
    }
  })

// An attached index has unknown previous physical work. Validate its full
// independent coverage and repeat the checked queries; report only work
// measured in this invocation, never reconstruct a cold throughput or
// adaptive SOUL history from an interrupted one.
const resumeEnabled=qaMode==='attach'&&binary&&(counts||distribution)&&
  process.env.SOULDEX_TEST_DOCUMENT_DIR&&process.env.SOULDEX_TEST_DOCUMENT_WORK

test('native resumed-index verification and warm answers from a persistent QA session',
  {skip:!resumeEnabled&&'requires attach mode and an independent reference'},async()=>{
    const pair=counts?JSON.parse(readFileSync(counts,'utf8')):undefined
    const freq=distribution?JSON.parse(readFileSync(distribution,'utf8')):undefined
    if(pair){assert.equal(pair.errors,0);assert.equal(pair.phrases.length,2)}
    if(freq)assert.ok(freq.complete&&!freq.errors&&freq.phrases.length>=3&&freq.histogram.length===freq.phrases.length+1)
    const {documents,passages}=pair??freq
    if(pair&&freq)assert.deepEqual([pair.documents,pair.passages],[freq.documents,freq.passages])
    const {analyzeData}=await desktop(true)
    const native=session('attach')
    let seal,graded=false
    try{
      const ready=await native.read(),{grant,owner}=ready
      seal=checkedCheckpoint(ready,'attach')
      assert.ok(!grant.skipped)
      assert.equal(grant.files,documents)
      async function ask(phase,question,verify){
        const calls=[],timing={}
        globalThis.nativeCollection=async(cmd,message)=>{
          assert.equal(cmd,'data')
          assert.equal(message.owner,owner)
          assert.deepEqual(message.sources,seal.sources)
          assert.deepEqual(message.versions,seal.versions)
          calls.push(message.op)
          return native.invoke(message,timing)
        }
        // Fresh renderer context on every query, so a warm answer has to
        // come from the reattached native index rather than chat history.
        const user={role:'user',id:crypto.randomUUID(),datasets:[grant],content:question,localOnly:true}
        const c={id:owner,policy:'off',versions:[],datasets:[grant],messages:[user]}
        const started=performance.now()
        const answer=await analyzeData(c,'en',{signal:new AbortController().signal,phase(){},
          ui:en=>en,hasModel:false,call:()=>assert.fail('Unexpected inference in resumed index verification')})
        const d=answer.data
        assert.ok(d?.complete&&!d.fallback&&!d.approximate&&d.version===grant.version)
        assert.ok(d.verification.operations)
        assert.deepEqual(calls.filter(op=>op!=='inspect'),['query','list'])
        assert.ok(Number.isSafeInteger(d.indexedFiles)&&d.indexedFiles>=0&&d.indexedFiles<=documents)
        verify(answer)
        console.log(JSON.stringify({phase,binding:seal.binding,documents,passages,indexedThisRun:d.indexedFiles,
          cached:d.cached,wallMs:Math.round(performance.now()-started),nativeMs:timing,
          workerMs:d.elapsedMs,indexBytes:d.indexBytes,peakBytes:d.peakBytes}))
        return answer
      }
      await ask('resumed-index-coverage','How many documents were indexed?',({data})=>{
        assert.equal(data.documentStats?.readable,documents)
        assert.equal(data.documentStats?.passages,passages)
        if(freq)assert.equal(data.documentStats?.sections,freq.sections)
      })
      if(pair){
        const [a,b]=pair.phrases.map(p=>'"'+p+'"')
        const question='Compare how many documents mention '+a+' and '+b+'?'
        const check=answer=>{
          const d=answer.data
          assert.equal(d.coverage.documents,documents)
          assert.equal(d.coverage.passages,passages)
          assert.equal(d.coverage.matchedDocuments,pair.expected.left+pair.expected.right-pair.expected.both)
          assert.deepEqual(d.phraseDocuments,[pair.expected.left,pair.expected.right])
          for(const k of ['left','right','both','leftOnly','rightOnly'])assert.equal(d.overlap[k],pair.expected[k])
          checkCitations(d,answer.content,pair.phrases,false)
        }
        const first=await ask('resumed-verified-comparison',question,check)
        await ask('resumed-warm-comparison',question,warm=>{
          check(warm)
          assert.ok(warm.data.cached&&warm.data.indexedFiles===0)
          assert.deepEqual(warm.data.citations,first.data.citations)
        })
      }
      if(freq){
        const question='How many documents mention at least two of these phrases: '+freq.phrases.map(p=>'"'+p+'"').join(', ')+'?'
        const check=answer=>{
          const d=answer.data
          assert.deepEqual(d.rows,freq.histogram.map((n,i)=>[String(i),String(n)]))
          assert.deepEqual(d.frequency.counts,freq.counts)
          assert.deepEqual(d.frequency.byMatches,freq.byMatches)
          assert.equal(d.coverage.matchedPassages,freq.matches)
          assert.equal(d.coverage.matchedDocuments,documents-freq.histogram[0])
        }
        const first=await ask('resumed-verified-distribution',question,check)
        await ask('resumed-warm-distribution',question,warm=>{
          check(warm)
          assert.ok(warm.data.cached&&warm.data.indexedFiles===0)
          assert.deepEqual(warm.data.citations,first.data.citations)
        })
      }
      graded=true
    }finally{
      delete globalThis.nativeCollection
      await native.close()
      if(graded&&seal)await revokeCheckpoint(seal)
    }
  })

// Recovery can be abandoned without selecting or reading its former corpus.
test('explicit revoke of a persistent QA checkpoint without a corpus scan',
  {skip:!(qaMode==='revoke'&&binary&&process.env.SOULDEX_TEST_DOCUMENT_WORK)},async()=>revokeCheckpoint())
