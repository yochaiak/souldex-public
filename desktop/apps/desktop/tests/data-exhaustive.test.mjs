import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const binary=process.env.SOULDEX_DATA_TEST_BINARY
const root=fileURLToPath(new URL('../../../',import.meta.url))
const bundle=await rolldown({input:'exhaustive',platform:'node',plugins:[{
  name:'local-collection',
  resolveId(id){if(id==='exhaustive'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0exhaustive')return ['agent','dataDocumentRequest','dataPolicy','soulPolicy'].map(name=>
      'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(...args)=>globalThis.localCollection(...args)'
  }
}]})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {documentRequest,execute,toolHistory,dataRecommendation}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=exhaustive.mjs').toString('base64'))

test('an explicit request to list every hit is separate from the quoted terms',()=>{
  for(const text of ['List all passages containing "local"','Find all documents containing "a" and "b"',
    'הצג את כל הקטעים עם ״data״','הצג את כל המסמכים עם ״local״'])
    assert.equal(documentRequest(text)?.exhaustive,true)
  for(const text of ['Find passages containing "all"','הצג קטעים עם ״כל״']){
    const request=documentRequest(text)
    assert.equal(request?.kind,'passages')
    assert.ok(!request.exhaustive)
  }
})

// Use the production broker, reader, verifier and SOUL replay. A fresh grant
// and a private temporary index keep this independent of any user collection.
test('bounded excerpts cannot complete an exhaustive list or promote a restored conversation',
  {skip:!binary,timeout:30000},async t=>{
    const folder=mkdtempSync(join(realpathSync(tmpdir()),'souldex-list-'))
    const corpus=join(folder,'corpus'),work=join(folder,'work')
    t.after(()=>rmSync(folder,{recursive:true,force:true}))
    mkdirSync(corpus)
    mkdirSync(work)
    for(const file of ['README.md','docs/DATA.md','docs/WORD.md','docs/BACKGROUND.md',
      'docs/API.md','docs/PROJECTS.md','docs/OFFICE-EDITS.md','docs/LOCAL-MODELS.md'])
      copyFileSync(join(root,file),join(corpus,basename(file)))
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
        const line=await lines.next()
        assert.ok(!line.done,'Native data session exited')
        const raw=line.value.match(/SD_RESULT=(.*)/)?.[1]
        if(raw){
          const frame=JSON.parse(raw)
          assert.ok(!frame.error,'Native data operation failed')
          return frame
        }
      }
    }
    try{
      const {grant,owner}=await read()
      const versions=[grant.version]
      let c={id:owner,policy:'auto',versions:[],datasets:[grant],messages:[]}
      globalThis.localCollection=async(cmd,{message,observation})=>{
        if(cmd==='context_state'){
          const text=execFileSync(binary,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],
            {input:JSON.stringify({op:'context',observation})+'\n',encoding:'utf8',timeout:5000})
          return JSON.parse(text.match(/SOUL_RESULT=(.*)/)[1])
        }
        assert.ok(cmd==='data'&&['query','list'].includes(message.op)&&message.owner===owner)
        assert.deepEqual(message.sources,[grant.id])
        assert.deepEqual(message.versions,versions)
        child.stdin.write(JSON.stringify(message)+'\n')
        return (await read()).answer
      }
      const user=content=>({id:crypto.randomUUID(),role:'user',localOnly:true,datasets:c.datasets,content})
      const history=state=>toolHistory(state).filter(e=>e.tool==='data').length
      async function ask(text,locale='en'){
        c.messages.push(user(text))
        const saved={role:'assistant',id:crypto.randomUUID(),state:'done'}
        const answer=await execute(c,locale,{signal:new AbortController().signal,phase(){},delta(){},
          evidence:record=>Object.assign(saved,record)})
        assert.equal(answer.inputTokens+answer.outputTokens,0)
        assert.ok(answer.data?.verification?.operations)
        c.messages.push({...saved,...answer})
        c=JSON.parse(JSON.stringify(c))
        return c.messages.at(-1)
      }
      await ask('How many documents were indexed?')
      for(const [text,locale] of [['List all passages containing "the"','en'],['הצג את כל הקטעים עם ״and״','he']]){
        const m=await ask(text,locale),d=m.data
        assert.ok(d.limited&&d.citations.length>0&&d.citations.length<d.coverage.matchedPassages)
        assert.equal(d.complete,false)
        assert.equal(m.objective.phase,'partial')
        assert.ok(!m.soulOutcomes?.some(e=>e.tool==='data'&&e.status==='verified'))
        assert.match(m.content,locale==='he'?/הרשימה חלקית/:/list is incomplete/i)
        assert.match(m.content,/\[S1\]/)
      }
      const next=()=>({...c,messages:[...c.messages,user('How many documents contain "memory"?')]})
      const recommend=state=>dataRecommendation(state,state.datasets[0].version,'search')
      assert.equal(history(next()),0)
      const normal=await recommend(next())
      assert.equal(normal.reuseSchema,false)
      // The very same cached evidence can represent every matching document.
      const cached=(await ask('List all documents containing "the"')).data
      assert.ok(cached.cached&&cached.complete)
      assert.equal(history(next()),0)
      for(const [text,locale] of [['List all documents containing "local"','en'],['הצג את כל המסמכים עם ״a״','he']]){
        const m=await ask(text,locale),d=m.data
        assert.ok(!d.cached&&d.complete&&d.limited&&d.coverage.matchedPassages>d.citations.length)
        assert.equal(d.coverage.representedDocuments,d.coverage.matchedDocuments)
        assert.equal(m.objective.phase,'complete')
      }
      const restored=next()
      assert.equal(history(restored),2)
      assert.equal((await recommend(restored)).reuseSchema,false)
      const changed=structuredClone(restored)
      changed.datasets[0].version+='-changed'
      assert.equal(history(changed),0)
      assert.deepEqual(await recommend(changed),normal)
      // Legacy records used the same plan for both units and could store
      // complete=true for an exhaustive list with only a few passages shown.
      const legacy=structuredClone(restored)
      for(const q of [legacy.messages.at(-5),legacy.messages.at(-3)]){
        const plan=documentRequest(q.content).plan
        q.content=q.content.replace('documents','passages').replace('המסמכים','הקטעים')
        assert.deepEqual(documentRequest(q.content).plan,plan)
      }
      assert.equal(history(legacy),0)
      assert.deepEqual(await recommend(legacy),normal)
      const count=await ask('How many documents contain "memory"?')
      assert.ok(count.data.frequency&&count.data.complete)
      assert.equal(count.objective.phase,'complete')
      const heading=readFileSync(join(corpus,'WORD.md'),'utf8').split('\n')[0].replace(/^#+\s*/,'')
      const small=await ask('List all passages containing "'+heading+'"')
      assert.ok(small.data.complete&&small.data.citations.length>0)
      assert.equal(small.data.citations.length,small.data.coverage.matchedPassages)
      assert.equal(small.objective.phase,'complete')
      assert.doesNotMatch(small.content,/list is incomplete/i)
    }finally{
      delete globalThis.localCollection
      child.stdin.end()
      assert.equal(await done,0)
    }
  })
