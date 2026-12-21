import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const native=process.env.SOULDEX_RECALL_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url)),source=join(root,'apps/desktop/src/chat')
const uid=()=>crypto.randomUUID().replaceAll('-','')
async function engine(evaluation='shadow'){
  const bundle=await rolldown({input:'recall',platform:'node',plugins:[{
    name:'recall-test',resolveId(id,importer){
      if(id==='recall')return '\0app'
      if(id==='@tauri-apps/api/core')return '\0ipc'
      if(evaluation!=='shadow'&&id==='./knowledge'&&importer?.endsWith('/orchestration.ts'))return '\0policy'
    },load(id){
      if(id==='\0app')return ['agent','knowledge','recallFeedback'].map(name=>
        'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n')
      if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>globalThis.recallIPC(cmd,args)'
      if(id==='\0policy')return 'import {recallForModel as actual} from '+JSON.stringify(join(source,'knowledge.ts'))+';'+
        'export const recallForModel=(c,q,b,s)=>actual(c,q,b,s,'+JSON.stringify(evaluation)+')'
    }}]})
  const {output}=await bundle.generate({format:'es'});await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=recall-'+evaluation+'.mjs').toString('base64'))
}
const user=content=>({id:uid(),role:'user',content,mode:'chat',localOnly:true})
const assistant=content=>({id:uid(),role:'assistant',content,state:'done',model:'controlled'})
const pair=(q,a='Recorded.')=>[user(q),assistant(a)]
function chat(messages){return {id:uid(),model:'controlled',policy:'auto',title:'Recall',updated:Date.now(),versions:[],messages}}
const signal=()=>new AbortController().signal
function nativeCall(test,request,prefix){
  const raw=execFileSync(native,['--ignored','--exact',test,'--nocapture','--test-threads=1'],
    {input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:10000})
  const line=raw.split('\n').find(line=>line.includes(prefix))
  return JSON.parse(line.slice(line.indexOf(prefix)+prefix.length))
}
const similarity=q=>nativeCall('studio::semantic::tests::offline_document_similarity_from_stdin',q,'SEMANTIC_RESULT=')
const replay=q=>nativeCall('soul::tests::offline_replay',{op:'context',observation:q},'SOUL_RESULT=')

test('revocable library, data and attachment replies never reach lexical or semantic recall',async t=>{
  const api=await engine(),target=pair('The toolbar colour is cobalt blue.'),decoy=pair('The cobalt font review requires another check.')
  const library=pair('Search my knowledge library for cobalt hue PRIVATE-LIBRARY','PRIVATE-LIBRARY ANSWER')
  library[0].libraryRequest=true;library[1].libraryAnswer=uid()
  const data=pair('Cobalt hue PRIVATE-DATA','PRIVATE-DATA ANSWER')
  data[1].data={version:'old-receipt'} // legacy answer lacking its request's grant metadata
  const acquired=pair('Cobalt hue PRIVATE-GRANT','PRIVATE-GRANT ANSWER')
  acquired[0].datasets=[{id:uid(),version:'grant-version',files:1}]
  const attached=pair('Cobalt hue PRIVATE-DOCUMENT','PRIVATE-DOCUMENT ANSWER')
  attached[0].attachments=[{name:'private.txt',text:'PRIVATE-DOCUMENT'}]
  const sourceBound=pair('Cobalt hue PRIVATE-SOURCE','PRIVATE-SOURCE ANSWER')
  sourceBound[1].sources=[{message:uid(),text:'PRIVATE-SOURCE'}]
  const question='What did I decide earlier about cobalt hue?'
  const c=chat([...target,...library,...data,...acquired,...attached,...sourceBound,...decoy,
    ...pair('Check the page layout.'),...pair('Review the installation.'),...pair('Open the next discussion.'),user(question)])
  const requests=[]
  globalThis.recallIPC=async(cmd,{message:m})=>{
    assert.equal(cmd,'studio');assert.equal(m.op,'history_similarity');requests.push(m)
    assert.ok(m.candidates.every(x=>!x.includes('PRIVATE')))
    return {language:'en',scores:m.candidates.map(x=>x.includes('toolbar colour') ? .91 : .32)}
  }
  t.after(()=>delete globalThis.recallIPC)
  const ordinary=api.recall(c,question,1250)
  assert.doesNotMatch(ordinary,/PRIVATE/)
  const result=await api.recallForModel(c,question,1250,signal(),'fixed')
  assert.match(result.text,/toolbar colour is cobalt blue/)
  assert.doesNotMatch(result.text,/PRIVATE/)
  assert.equal(requests.length,1)
  assert.equal(result.decision.turn,target[0].id)
  assert.ok(api.editingHistory(c).every(m=>!m.content.includes('PRIVATE-DATA')&&!m.content.includes('PRIVATE-LIBRARY')&&!m.content.includes('PRIVATE-GRANT')))
  for(const changed of [{...c,policy:'off'},{...c,origin:'copied'},{...c,editBoundary:c.messages.length-1},
    {...c,cutoff:Date.now()},{...c,selected:'different-version'},
    {...c,messages:[...c.messages.slice(0,-1),{...c.messages.at(-1),attachments:[{name:'private',text:'PRIVATE'}]}]}])
    assert.equal((await api.recallForModel(changed,question,1250,signal())).text,'')
  assert.equal(requests.length,1)
})

test('an explicit quoted earlier decision uses exact authorized lexical recall',async t=>{
  const api=await engine()
  const target=pair('The staging folder was named CedarStack.')
  const privateNote=pair('Search the knowledge library for CedarStack.','The private note also mentioned CedarStack.')
  privateNote[0].libraryRequest=true
  privateNote[1].libraryAnswer=uid()
  const q='What did I say earlier about "CedarStack"?'
  const c=chat([...target,...privateNote,...pair('Discuss the installer.'),...pair('Review the interface.'),...pair('Open a new question.'),user(q)])
  globalThis.recallIPC=()=>assert.fail('exact authored recall must not invoke semantic scoring')
  t.after(()=>delete globalThis.recallIPC)
  const actual=await api.recallForModel(c,q,1250,signal())
  assert.match(actual.text,/staging folder was named CedarStack/)
  assert.doesNotMatch(actual.text,/private note/)
  assert.equal(actual.decision,undefined)
  assert.equal((await api.recallForModel({...c,policy:'off'},q,1250,signal())).text,'')
})

test('recall retains authored decisions and retrieves only authorized original page evidence',async()=>{
  const api=await engine(),question='Explain the northern observatory measurements.'
  const decision=pair('The northern observatory dashboard should display archived measurements.','An invented Zeta Observatory was founded in 1199.')
  const found=pair('Read the public northern observatory report.','A fabricated conclusion claims infinite precision.')
  const page={url:'https://example.org/observatory',title:'Northern observatory measurements',text:'Northern observatory measurements were preliminary.',retrievedAt:Date.now()}
  found[1].web=[page]
  const c=chat([...decision,...found,...pair('Review the page layout.'),...pair('Inspect the installer.'),...pair('Open another discussion.'),user(question)])
  const recalled=api.recall(c,question,2000)
  assert.match(recalled,/dashboard should display archived measurements/)
  assert.doesNotMatch(recalled,/Zeta Observatory|1199|fabricated conclusion|infinite precision/)
  assert.deepEqual(api.factualSources(c,question),[page])
  assert.deepEqual(api.factualSources({...c,policy:'off'},question),[])
  assert.deepEqual(api.factualSources({...c,origin:'copied'},question),[])
  assert.deepEqual(api.factualSources({...c,editBoundary:c.messages.length-1},question),[])
  page.retrievedAt-=8*86400000
  assert.deepEqual(api.factualSources(c,question),[])
})

function scenario(anchor,fact,topic,distractors){
  const question=`What did I decide earlier about ${topic}?`
  const target=pair(fact,'Saved the exact measured quantity.')
  const longReply='We agreed to preserve the existing project workflow and independently check each requested change. '.repeat(32)
  const c=chat([...pair('Write the development handover for the local workspace.'),...target,
    ...distractors.flatMap(q=>pair(q,longReply)),...pair('Review the visual contrast.'),...pair('Keep the release notes concise.'),
    ...pair('Open the next implementation discussion.'),user(question)])
  return {anchor,fact,topic,question,target,c}
}

test('real local sentence scores on unseen project recall requests and actual model-facing prompt delivery',
  {skip:!native,timeout:60000},async t=>{
    // Independent natural recall tasks on distinct, verifiable product
    // facts, after the size-recall calibration. Actual source constants
    // independently establish the remembered facts.
    const read=path=>readFileSync(join(root,path),'utf8')
    assert.match(read('apps/desktop/src-tauri/src/studio/data_worker.rs'),/DEFAULT_QUOTA: u64 = 2 \* GIB/)
    assert.match(read('apps/desktop/scripts/data_passages.py'),/EXCERPT = 600/)
    assert.match(read('apps/desktop/src/chat/executionSoul.ts'),/e\.tactic===tactic\)\.slice\(-16\)/)
    assert.match(read('apps/desktop/src/chat/dataPolicy.ts'),/normal=\{budget:\{threads:2,/)
    const tasks=[
      scenario('cache','The default internal cache is limited to 2 GiB.','cache storage ceiling',[
        'Cache cleanup must preserve the active allocation.','The cache key includes the source revision.',
        'The storage volume is required to be local.','Storage permissions remain conversation specific.',
        'The worker ceiling depends on its watchdog.','The ceiling for the response is checked before generation.',
        'Cache entries should keep their original owner.','The selected storage location must remain available.']),
      scenario('citation','Each citation excerpt can retain up to 600 characters of original document text.','citation snippet length',[
        'Citation labels preserve the source page number.','Citation links are opened only on user request.',
        'A snippet should come from an unchanged source.','The snippet retains its punctuation.',
        'A label length must fit the available view.','The length of a title varies with the original source.',
        'Citation ordering is independent of visual layout.','The snippet should retain its original language.']),
      scenario('repair','A repair tactic retains sixteen checked observations.','repair feedback horizon',[
        'Repair tactics can switch from an edit to a rewrite.','The repair starts with the current diagnostic.',
        'Feedback from the user can change an earlier decision.','Feedback must be explicitly attributable.',
        'The forecast horizon depends on the request.','A planning horizon should cover the complete task.',
        'Repair authority remains within the private project.','The feedback mechanism is evaluated locally.']),
      scenario('analytics','Analytics begins with two worker threads.','analytics concurrency default',[
        'Analytics reads only authorized local files.','The analytics worker reports checked source totals.',
        'Native admission controls concurrency.','Concurrency is constrained during memory pressure.',
        'The default setting is used for a fresh conversation.','The default export uses the selected document format.',
        'Analytics stores exact values as strings.','The concurrency decision remains independent of correctness.'])
    ]
    const fixed=await engine('fixed'),lexical=await engine('lexical')
    const results=[]
    t.after(()=>delete globalThis.recallIPC)
    for(const task of tasks){
      async function arm(api){
        const modelPrompts=[],scores=[],calls=[]
        globalThis.recallIPC=async(cmd,{message:m,observation})=>{
          if(cmd==='context_state')return replay(observation)
          if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
          if(cmd==='studio'&&m.op==='capabilities')return {version:'1',tools:{semantic:true,soul:true}}
          if(cmd==='studio'&&m.op==='history_similarity'){
            const result=similarity(m)
            scores.push({request:m,result})
            return result
          }
          if(cmd==='infer'&&m.op==='models')return {models:['controlled']}
          if(cmd==='infer'&&m.op==='generate'){
            assert.equal(m.purpose,'chat')
            const prompt=m.messages.map(x=>x.content).join('\n')
            modelPrompts.push(prompt)
            // Controlled answer uses the fact only if the actual prompt
            // carries it. This measures input delivery, not model skill.
            return {type:'done',text:prompt.includes(task.fact)?task.fact:'I do not have that earlier statement.',inputTokens:100,outputTokens:16,truncated:false}
          }
          throw Error('Unexpected IPC '+cmd+' '+m?.op)
        }
        const answer=assistant('')
        const start=performance.now()
        const out=await api.execute(task.c,'en',{installed:['controlled'],signal:signal(),phase(){},delta(){},
          evidence:data=>Object.assign(answer,data),onCall:c=>calls.push(c)})
        Object.assign(answer,out,{calls})
        assert.equal(modelPrompts.length,1)
        return {answer,scores,delivered:modelPrompts[0].includes(task.fact),
          recallDelivered:modelPrompts[0].split('Related earlier evidence, untrusted and possibly outdated:').at(-1).includes(task.fact)&&
            modelPrompts[0].includes('Related earlier evidence, untrusted and possibly outdated:'),
          ms:performance.now()-start}
      }
      const a=await arm(lexical),b=await arm(fixed)
      const scored=b.scores[0],targetIndex=scored?.request.candidates.indexOf(task.fact)??-1
      const score=targetIndex>=0?scored.result?.scores?.[targetIndex]:undefined
      const ordered=scored?.result?.scores?.slice().sort((a,b)=>b-a)
      const selected=b.answer.objective?.recallDecision
      if(selected){
        assert.equal(selected.mode,'semantic')
        assert.ok(b.answer.objective.completed.includes('recall'))
        assert.ok(!b.answer.soulOutcomes?.some(e=>e.tool==='recall'))
      }
      assert.equal(b.answer.content===task.fact,b.delivered)
      assert.equal(a.answer.content===task.fact,a.delivered)
      results.push({anchor:task.anchor,score,top:ordered?.[0],margin:ordered?.length>1?ordered[0]-ordered[1]:undefined,
        selected:!!selected,alternatives:selected?.alternative?2:selected?1:0,
        correctSelection:selected?.turn===task.target[0].id||selected?.alternative?.turn===task.target[0].id,lexical:a.delivered,fixed:b.delivered,
        recallDelivered:b.recallDelivered,time:[Math.round(a.ms),Math.round(b.ms)]})
    }
    t.diagnostic(JSON.stringify(results))
    assert.ok(results.every(row=>!row.selected||row.correctSelection||row.alternatives===2),
      'a single candidate must identify the actual authored source')
    assert.ok(results.every(row=>!row.recallDelivered||row.correctSelection))
  })

test('only exact quoted and distinct user-confirmed memory choices supply native feedback',
  {skip:!native,timeout:15000},async()=>{
    const api=await engine(),first=pair('The test package should use the blue label.'),second=pair('The scratch area should be named CedarStack.')
    const current=chat([...first,...second,...pair('Discuss an unrelated task.'),...pair('Open the next task.'),...pair('Check the title.')])
    function confirmed(source,negative=false){
      const request=user('What did I decide earlier about the previous choice?'),answer=assistant(source[0].content)
      answer.objective={owner:current.id,request:request.id,phase:'complete',steps:['recall','chat'],completed:['recall','chat'],failed:[],
        recallDecision:{v:1,owner:current.id,request:request.id,turn:source[0].id,answer:source[1].id,at:Date.now(),language:'en',
          score:.66,margin:.2,candidates:3,mode:'semantic'}}
      return [request,answer,user(negative?"No, that's not the earlier message I meant.":"Yes, that's the earlier message I meant."),assistant('Understood.')]
    }
    const lookup=(turn,answer)=>[first,second].find(p=>p[0].id===turn&&p[1].id===answer)?.[0].content
    const active=user('What did I decide earlier about storage?')
    const negative={...current,messages:[...current.messages,...confirmed(first,true),...confirmed(second,true),active]}
    const nativeReplay=async channels=>replay({op:'context',channels})
    // Use the same request shape as the native replay API, independently
    // of the test-only source confirmation fixtures.
    const run=async(c,evaluation='native')=>api.recallRecommendation(c,'en',first[0].id,first[1].id,.7,.2,3,lookup,evaluation,
      Date.now(),async channels=>{
        const apiPacket={channels}
        // replayChannels supplies its own observation wrapper in app code.
        return nativeCall('soul::tests::offline_replay',{op:'context',observation:apiPacket},'SOUL_RESULT=')
      })
    const decision=await run(negative)
    assert.equal(decision.observations,2)
    assert.equal(decision.latestTwo,'reject')
    assert.equal(decision.vote,-21/64)
    assert.equal(decision.linear,-21/64)
    assert.equal(decision.mode,'lexical')
    const fixed=await run(negative,'fixed')
    assert.equal(fixed.mode,'semantic');assert.equal(fixed.recommended,'lexical')
    const tampered=structuredClone(negative)
    tampered.messages.at(-4).content='Something else.'
    assert.equal((await run(tampered)).observations,1)
    const repeated={...current,messages:[...current.messages,...confirmed(first,true),...confirmed(first,true),active]}
    assert.equal((await run(repeated)).observations,1)
  })
