// Opt-in, synthetic QA fixture. The ignored native test helper owns a
// marked private journal and uses the normal data broker, then closes and
// reattaches it. No existing app journal or corpus participates.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const binary=process.env.SOULDEX_DATA_TEST_BINARY
async function desktop(){
  const input=fileURLToPath(new URL('../src/chat/dataTurn.ts',import.meta.url))
  const bundle=await rolldown({input,platform:'node',plugins:[{
    name:'persistent-qa-session',resolveId:id=>id==='@tauri-apps/api/core'?'\0qa-session':undefined,
    load:id=>id==='\0qa-session'?'export class Channel{};export const invoke=(cmd,{message})=>globalThis.qaSessionIPC(cmd,message)':undefined
  }]})
  const {output}=await bundle.generate({format:'es'})
  await bundle.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
}

function openSession(env,mode){
  const child=spawn(binary,['--ignored','--exact','studio::data::tests::local_collection_session',
    '--nocapture','--test-threads=1'],{stdio:['pipe','pipe','ignore'],
    env:{...env,SOULDEX_TEST_DOCUMENT_SESSION_MODE:mode}})
  child.stdin.on('error',()=>{})
  const exited=new Promise(resolve=>{
    child.once('error',()=>resolve(-1))
    child.once('close',code=>resolve(code))
  })
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(){
    for(;;){
      const {done,value}=await lines.next()
      if(done)throw Error('Native QA session ended before sending its result')
      const prefix=value.indexOf('SD_RESULT=')
      if(prefix>=0){
        const frame=JSON.parse(value.slice(prefix+10))
        if(frame.error)throw Error(frame.error)
        return frame
      }
    }
  }
  return {
    read,
    async invoke(message){
      child.stdin.write(JSON.stringify(message)+'\n')
      const frame=await read()
      assert.ok(Object.hasOwn(frame,'answer'))
      return frame.answer
    },
    async close(){child.stdin.end();assert.equal(await exited,0,'Native QA session failed')},
    async refused(){
      child.stdin.end()
      for(;;){
        const {done,value}=await lines.next()
        if(done)break
        assert.ok(!value.includes('SD_RESULT='),'Unexpected native QA attachment')
      }
      assert.notEqual(await exited,0,'Native QA attach should be refused')
    }
  }
}

function marked(path,name,magic){
  mkdirSync(path,{mode:0o700})
  writeFileSync(join(path,name),magic,{mode:0o600,flag:'wx'})
  return path
}

for(const separateHome of [false,true])test(`persistent QA ${separateHome?'separate':'shared'} home reuses the exact grants and indexed evidence`,
  {skip:!binary&&'requires a native Rust test binary with the persistent QA driver',timeout:60000},async t=>{
    const fixture=mkdtempSync(join(realpathSync(tmpdir()),'souldex-qa-checkpoint-'))
    const corpus=join(fixture,'corpus'),work=join(fixture,'work')
    mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
    t.after(()=>rmSync(fixture,{recursive:true,force:true}))
    const texts=['Cedar and amber are in this record.','Cedar and maple are in this record.','Maple and oak are in this record.']
    for(const [i,text] of texts.entries())writeFileSync(join(corpus,`record-${i}.txt`),text+'\n')
    const id=randomBytes(16).toString('hex')
    const dir=marked(join(work,'.souldex-qa-collection-'+id),'QA_COLLECTION_SESSION','souldex-qa-collection-session-v1\n')
    const env={...process.env,SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work,
      SOULDEX_TEST_DOCUMENT_SESSION:dir,SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE:separateHome?'1':'0'}
    delete env.SOULDEX_TEST_DOCUMENT_SESSION_HOME
    let home=dir
    if(separateHome){
      home=marked(join(fixture,'.souldex-qa-home-'+id),'QA_COLLECTION_HOME','souldex-qa-collection-home-v1\n')
      env.SOULDEX_TEST_DOCUMENT_SESSION_HOME=home
    }
    const {analyzeData}=await desktop()
    let native=openSession(env,'create'),grant,owner,checkpoint
    t.after(()=>{delete globalThis.qaSessionIPC})
    async function ask(term){
      const calls=[]
      globalThis.qaSessionIPC=async(cmd,message)=>{
        assert.equal(cmd,'data')
        assert.deepEqual(message.sources,[grant.id])
        assert.deepEqual(message.versions,[grant.version])
        assert.equal(message.owner,owner)
        calls.push(message.op)
        return native.invoke(message)
      }
      // A fresh conversation turn bypasses any renderer history that could
      // answer from the previous message. Reuse must come from native storage.
      const c={id:owner,policy:'off',datasets:[grant],versions:[],messages:[{id:randomUUID(),role:'user',
        datasets:[grant],localOnly:true,content:`How many documents mention "${term}"?`}]}
      const answer=await analyzeData(c,'en',{signal:new AbortController().signal,phase(){},ui:en=>en,hasModel:false,
        call:()=>assert.fail('Unexpected inference')})
      assert.deepEqual(calls,['query','list'])
      assert.equal(answer.data?.version,grant.version)
      assert.equal(answer.data?.complete,true)
      assert.equal(answer.data?.coverage?.matchedDocuments,2)
      return answer.data
    }
    try{
      ({grant,owner,checkpoint}=await native.read())
      assert.equal(grant.files,3)
      assert.deepEqual(checkpoint,{mode:'create',binding:checkpoint.binding,sources:[grant.id],versions:[grant.version]})
      assert.match(checkpoint.binding,/^[a-f0-9]{64}$/)
      const first=await ask('cedar')
      assert.equal(first.indexedFiles,3)
      assert.equal(first.cached,false)
      await native.close()
      native=undefined
      assert.ok(existsSync(join(home,'home','conversations.sqlite')))
      assert.ok(existsSync(join(dir,'binding.json')))
      if(separateHome){
        const wrong=join(fixture,'other');mkdirSync(wrong,{mode:0o700})
        const other=marked(join(wrong,'.souldex-qa-home-'+id),'QA_COLLECTION_HOME','souldex-qa-collection-home-v1\n')
        await openSession({...env,SOULDEX_TEST_DOCUMENT_SESSION_HOME:other},'attach').refused()
        assert.ok(!existsSync(join(other,'home')))
      }
      native=openSession(env,'attach')
      const attached=await native.read()
      assert.deepEqual(attached,{grant,owner,checkpoint:{...checkpoint,mode:'attach'}})
      const cached=await ask('cedar')
      assert.equal(cached.cached,true)
      assert.equal(cached.indexedFiles,0)
      assert.deepEqual(cached.citations,first.citations)
      const fresh=await ask('maple')
      assert.equal(fresh.cached,false)
      assert.equal(fresh.indexedFiles,0,'The reopened broker must reuse the index for a different query')
      await native.close()
      native=undefined
      if(!separateHome){
        // Exercise the same recovery grade a future benchmark will use.
        // These independent reference counts are computed from three authored
        // one-passage fixtures. No cold measurement is reconstructed.
        const counts=join(fixture,'counts.json')
        writeFileSync(counts,JSON.stringify({documents:3,passages:3,phrases:['cedar','maple'],errors:0,
          expected:{left:2,right:2,both:1,leftOnly:1,rightOnly:1}}))
        const driver=fileURLToPath(new URL('./data-native-collection.test.mjs',import.meta.url))
        const resumeEnv={...env,SOULDEX_TEST_COUNTS:counts,SOULDEX_TEST_DOCUMENT_SESSION_MODE:'attach'}
        delete resumeEnv.SOULDEX_TEST_FREQUENCY
        // The benchmark runs in a separate process with its own test runner.
        // An inherited node:test worker marker suppresses that runner entirely.
        delete resumeEnv.NODE_TEST_CONTEXT
        const output=execFileSync(process.execPath,['--test','--test-name-pattern','native resumed-index verification',driver],
          {env:resumeEnv,encoding:'utf8',timeout:45000,maxBuffer:64*1024})
        const frames=output.split('\n').flatMap(line=>{
          const raw=line.match(/\{"phase":.*\}$/)?.[0]
          return raw?[JSON.parse(raw)]:[]
        })
        assert.deepEqual(frames.map(f=>f.phase),['resumed-index-coverage','resumed-verified-comparison','resumed-warm-comparison','qa-session-revoked'])
        assert.ok(frames.every(f=>f.binding===checkpoint.binding))
        assert.ok(frames.slice(0,-1).every(f=>f.indexedThisRun===0))
        assert.equal(frames[2].cached,true)
        await openSession(env,'attach').refused()
        return
      }
      // A changed manifest cannot reattach the old grant, even though the
      // directory and its identity remain. Explicit revoke needs no corpus.
      writeFileSync(join(corpus,'record-0.txt'),texts[0]+'\nChanged fixture.\n')
      await openSession(env,'attach').refused()
      const revokeEnv={...env};delete revokeEnv.SOULDEX_TEST_DOCUMENT_DIR
      native=openSession(revokeEnv,'revoke')
      assert.deepEqual(await native.read(),{revoked:true,owner,sources:[grant.id],versions:[grant.version],
        checkpoint:{...checkpoint,mode:'revoke'}})
      await native.close()
      native=undefined
      await openSession(env,'attach').refused()
      assert.ok(existsSync(join(dir,'QA_COLLECTION_SESSION')),'Caller-owned directory is retained')
    }finally{
      if(native)await native.close()
    }
  })
