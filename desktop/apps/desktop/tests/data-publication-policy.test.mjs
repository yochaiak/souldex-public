// Opt in with a desktop Rust test binary and a small local directory of
// original documents. A private JSON file supplies three [title, title]
// pairs. The first two comparisons must be supported and the third must
// lack enough evidence. No questions, titles or answers go to test logs.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const binary=process.env.SOULDEX_DATA_TEST_BINARY
const corpus=process.env.SOULDEX_TEST_PUBLICATION_DIR
const cases=process.env.SOULDEX_TEST_PUBLICATION_PAIRS

async function desktop(){
  const build=await rolldown({input:'comparison',platform:'node',plugins:[{
    name:'local',
    resolveId(id){if(id==='comparison'||id==='@tauri-apps/api/core')return '\0'+id},
    load(id){
      if(id==='\0comparison')return ['agent','dataPolicy','soulPolicy'].map(name=>
        'export * from '+JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))).join('\n')
      if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(...args)=>globalThis.localComparison(...args)'
    }
  }]})
  const {output}=await build.generate({format:'es'})
  await build.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=comparison.mjs').toString('base64'))
}

test('only verified publication evidence on the active branch supports a new comparison',
  {skip:!(binary&&corpus&&cases),timeout:60000},async t=>{
    const {execute,toolHistory,dataRecommendation}=await desktop()
    const [first,second,missing]=JSON.parse(readFileSync(cases,'utf8'))
    const years=([a,b])=>'Compare publication years of "'+a+'" and "'+b+'"'
    const later=([a,b])=>'איזה מאמר פורסם מאוחר יותר, "'+a+'" או "'+b+'"?'
    const work=mkdtempSync(join(realpathSync(tmpdir()),'souldex-comparisons-'))
    t.after(()=>rmSync(work,{recursive:true,force:true}))
    const child=spawn(binary,['--ignored','--exact','studio::data::tests::local_collection_session',
      '--nocapture','--test-threads=1'],{stdio:['pipe','pipe','ignore'],env:{...process.env,
        SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}})
    const done=new Promise(resolve=>{
      child.once('error',()=>resolve(-1))
      child.once('close',code=>resolve(code))
    })
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
    async function read(){
      while(true){
        const item=await lines.next()
        assert.ok(!item.done,'Native data session exited')
        const raw=item.value.match(/SD_RESULT=(.*)/)?.[1]
        if(!raw)continue
        const frame=JSON.parse(raw)
        assert.ok(!frame.error,'Native data operation failed')
        return frame
      }
    }
    try{
      const {grant,owner}=await read()
      assert.ok(grant.files>1&&grant.files<=128&&!grant.skipped)
      const state={id:owner,policy:'auto',messages:[],versions:[],datasets:[grant]}
      let calls=[],votes=[],failAt=0,replayUnavailable=false
      globalThis.localComparison=async(cmd,{message,observation})=>{
        if(cmd==='context_state'){
          if(replayUnavailable)throw Error('soul_unavailable')
          const text=execFileSync(binary,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
            {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
          const result=JSON.parse(text.match(/SOUL_RESULT=(.*)/)[1])
          votes.push(result.states[0].vote)
          return result
        }
        assert.ok(cmd==='data'&&message.owner===owner&&['query','list'].includes(message.op))
        assert.deepEqual(message.sources,[grant.id])
        assert.deepEqual(message.versions,[grant.version])
        calls.push(message.op)
        if(calls.length===failAt)throw Error('data_changed')
        child.stdin.write(JSON.stringify(message)+'\n')
        return (await read()).answer
      }
      const turn=(c,content)=>({...c,messages:[...c.messages,{id:crypto.randomUUID(),content,role:'user',
        localOnly:true,datasets:structuredClone(c.datasets)}]})
      async function ask(c,content,locale='en'){
        calls=[]
        votes=[]
        const next=turn(c,content)
        const saved={id:crypto.randomUUID(),role:'assistant',state:'done'}
        const result=await execute(next,locale,{signal:new AbortController().signal,phase(){},delta(){},
          evidence:v=>Object.assign(saved,v)})
        assert.equal(result.inputTokens+result.outputTokens,0)
        const answer={...saved,...result}
        c.messages.push(next.messages.at(-1),answer)
        return answer
      }
      await ask(state,'How many documents were indexed?')
      for(const pair of [first,second]){
        const m=await ask(state,years(pair))
        assert.equal(m.data?.verification?.publication?.status,'verified')
        assert.equal(m.objective.phase,'complete')
        if(pair===first){
          const follow={...state,messages:[...state.messages]}
          // The first proof can be reused before there is enough history
          // for any budget decision. A stopped or changed original cannot.
          const next=await ask(follow,years([first[1],first[0]]))
          assert.deepEqual(calls,['list','list'])
          assert.equal(next.data.verification.publication.status,'reused')
          assert.equal(next.data.indexedFiles,0)
          assert.equal(next.data.ingestMs,undefined)
          assert.equal(next.data.indexCheckpoint,undefined)
          assert.ok(!next.soulOutcomes?.length)
          for(const change of [{state:'stopped'},{soulOutcomes:[]},{undo:true}]){
            const broken={...state,messages:[...state.messages.slice(0,-1),{...m,...change}]}
            await ask(broken,years(first))
            assert.deepEqual(calls,['query','list'])
          }
        }
      }
      const follow=later(second)
      const copy=()=>({...state,messages:structuredClone(state.messages)})
      const successful=copy()
      const result=await ask(successful,follow,'he')
      assert.deepEqual(calls,['list','list'])
      assert.equal(result.data?.verification?.publication?.status,'reused')
      assert.ok(result.data.cached&&!result.data.executionBudget&&result.data.peakBytes===0)
      assert.ok(!result.soulOutcomes?.some(e=>e.status==='verified'))
      assert.equal((await dataRecommendation(turn(successful,follow),grant.version,'search')).reuseSchema,false)
      const implicit=await ask(copy(),'ואיזה מהם פורסם מאוחר יותר?','he')
      assert.deepEqual(calls,['list','list'])
      assert.equal(implicit.data?.verification?.publication?.status,'reused')
      assert.ok(implicit.content===result.content)
      const reopened=structuredClone(successful)
      const days=await ask(reopened,'How many days apart?')
      assert.deepEqual(calls,['query','list'])
      assert.equal(days.data?.verification?.publication?.status,'verified')
      assert.ok(days.data.cached&&days.content.startsWith('Days between publication dates'))
      const daysHe=await ask(structuredClone(reopened),'מה ההפרש בימים?','he')
      assert.ok(daysHe.content.startsWith('ימים בין תאריכי הפרסום')&&
        daysHe.content.split('**')[1]===days.content.split('**')[1])

      // Carry the original measurement through checked follow-ups only.
      // Switching question, precision or locale must recompute the answer.
      for(const [question,locale,reference] of [
        ['How many days apart?','en',days],['מה ההפרש בימים?','he',daysHe],
        ['ואיזה מהם פורסם מאוחר יותר?','he',result]
      ]){
        const next=await ask(successful,question,locale)
        assert.deepEqual(calls,['list','list'])
        assert.equal(next.data?.verification?.publication?.status,'reused')
        assert.ok(next.content===reference.content&&!next.soulOutcomes?.length)
      }
      const pending=turn(successful,follow)
      assert.equal(toolHistory(pending).filter(e=>e.tool==='data').length,2)
      assert.equal((await dataRecommendation(pending,grant.version,'search')).reuseSchema,false)
      const branch=()=>({...successful,messages:[...successful.messages]})

      // An OR search has the same union in either order. A before/after
      // answer still depends on which title the user put first. Compare
      // the cited passages with a separate native query, ignoring only
      // the position of each passage in its receipt.
      const swapped=[second[1],second[0]]
      const before='Was "'+swapped[0]+'" published before "'+swapped[1]+'"?'
      const reversed=copy()
      const reverseAnswer=await ask(reversed,before)
      assert.deepEqual(calls,['list','list'])
      assert.equal(reverseAnswer.data.verification.publication.status,'reused')
      assert.ok(!reverseAnswer.soulOutcomes?.length&&/^(Yes|No)\./.test(reverseAnswer.content))
      const original=state.messages.at(-1).data
      assert.ok(reverseAnswer.data.sql===original.sql&&
        JSON.stringify(reverseAnswer.data.parameters)===JSON.stringify(original.parameters))
      const control=await ask({...copy(),policy:'off'},before)
      assert.deepEqual(calls,['query','list'])
      function cited(answer){
        return answer.content.replace(/\[S(\d+)\]/g,(_,n)=>{
          const ref=answer.data.citations[Number(n)-1]
          assert.ok(ref)
          return JSON.stringify([ref.id,ref.name,ref.section,ref.location,ref.passage,ref.text])
        })
      }
      assert.ok(control.data.plan.terms===reverseAnswer.data.plan.terms&&
        JSON.stringify(control.data.phraseDocuments)===JSON.stringify(reverseAnswer.data.phraseDocuments)&&
        cited(control)===cited(reverseAnswer))
      const reverseDays=await ask(reversed,'מה ההפרש בימים?','he')
      assert.deepEqual(calls,['list','list'])
      assert.ok(reverseDays.content.startsWith('ימים בין תאריכי הפרסום')&&
        reverseDays.content.split('**')[1]===days.content.split('**')[1])
      const forwardAgain=await ask(reversed,follow,'he')
      assert.deepEqual(calls,['list','list'])
      assert.ok(forwardAgain.content===result.content)
      assert.equal(toolHistory(turn(reversed,follow)).filter(e=>e.tool==='data').length,2)
      for(const patch of [{plan:original.plan},{phraseDocuments:[...original.phraseDocuments,0]}]){
        const copyAnswer={...reverseAnswer,data:{...reverseAnswer.data,...patch}}
        const changed={...reversed,messages:reversed.messages.map(m=>m===reverseAnswer?copyAnswer:m)}
        await ask(changed,before)
        assert.deepEqual(calls,['query','list'])
      }
      const disabled=await ask({...branch(),policy:'off'},before)
      assert.deepEqual(calls,['query','list'])
      assert.equal(disabled.data.verification.publication.status,'verified')
      // The same opaque ID in history cannot attest to a complete local
      // selection if that turn reports a different source population.
      for(const patch of [{live:true},{skipped:1},{files:grant.files-1}]){
        const history=copy()
        Object.assign(history.messages.at(-2).datasets[0],patch)
        assert.equal((await dataRecommendation(turn(history,before),grant.version,'search')).reuseSchema,false)
        await ask(history,before)
        assert.deepEqual(calls,['query','list'])
      }

      const broken=branch()
      broken.messages.splice(-6,2)
      const partial=branch()
      const prev=partial.messages.at(-3)
      partial.messages[partial.messages.length-3]={...prev,objective:{...prev.objective,phase:'partial'}}
      const tampered=branch()
      const changed=structuredClone(prev)
      changed.data.citations[0].text+=' '
      tampered.messages[tampered.messages.length-3]=changed
      const renamed=branch()
      renamed.messages[renamed.messages.length-4]={...renamed.messages.at(-4),content:years(first)}
      const rewarded=branch()
      rewarded.messages[rewarded.messages.length-3]={...prev,soulOutcomes:state.messages.at(-1).soulOutcomes}
      for(const c of [broken,partial,tampered,renamed,{...branch(),policy:'off'},
        rewarded,{...branch(),messages:structuredClone(successful.messages)}]){
        const fallback=await ask(c,follow,'he')
        assert.deepEqual(calls,['query','list'])
        assert.ok(fallback.content===result.content&&fallback.data.cached)
      }
      const intermediate=successful.messages.at(-4)
      const priorText=intermediate.content
      intermediate.content=years(first)
      await ask(branch(),follow,'he')
      assert.deepEqual(calls,['query','list'])
      intermediate.content=priorText
      intermediate.datasets[0].id=crypto.randomUUID()
      await ask(branch(),follow,'he')
      assert.deepEqual(calls,['query','list'])
      intermediate.datasets[0].id=grant.id
      const different=await ask(branch(),years(first))
      assert.deepEqual(calls,['query','list'])
      assert.equal(different.data.verification.publication.status,'verified')

      // A fresh renderer, amended receipt, disabled policy or changed
      // question must leave the decision to the checked worker path.
      const edited=copy()
      edited.messages.at(-1).data.citations[0].text+=' '
      const amended=copy()
      amended.messages.at(-2).content=later(second)
      for(const c of [structuredClone(state),edited,amended,{...copy(),policy:'off'}]){
        const control=await ask(c,follow,'he')
        assert.deepEqual(calls,['query','list'])
        assert.ok(control.content===result.content&&control.data.cached)
      }
      replayUnavailable=true
      for(const c of [copy(),branch()]){
        const ordinary=await ask(c,follow,'he')
        assert.deepEqual(calls,['list','list'])
        assert.equal(ordinary.data.verification.publication.status,'reused')
        assert.ok(ordinary.content===result.content&&ordinary.data.cached)
      }
      replayUnavailable=false
      for(failAt of [1,2]){
        for(const c of [copy(),branch()]){
          const m=await ask(c,follow,'he')
          assert.deepEqual(calls,Array(failAt).fill('list'))
          assert.ok(!m.data&&m.objective.phase==='partial')
        }
      }
      failAt=0
      const unresolved=await ask(state,years(missing))
      assert.equal(unresolved.data?.verification?.publication?.status,'withheld')
      assert.equal(unresolved.objective.phase,'partial')
      assert.ok(!unresolved.soulOutcomes?.some(e=>e.status==='verified'))
      // Recheck the original evidence when an old journal credits the
      // completed retrieval and omits the withheld comparison status.
      const restored=structuredClone(turn(state,follow))
      const old=restored.messages.at(-2)
      delete old.data.verification.publication
      delete old.data.fallback
      old.objective.phase='complete'
      old.objective.completed=['data']
      old.objective.failed=[]
      old.soulOutcomes[0].status='verified'
      assert.equal(toolHistory(restored).filter(e=>e.tool==='data').length,2)
      assert.equal((await dataRecommendation(restored,grant.version,'search')).reuseSchema,false)
    }finally{
      delete globalThis.localComparison
      child.stdin.end()
      assert.equal(await done,0)
    }
  })
