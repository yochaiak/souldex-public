// Actual local native data grant and indexed searches. Model planning and
// interpretation responses are controlled to exercise the no-hit recovery.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

const binary=process.env.SOULDEX_DATA_TEST_BINARY
const plan=terms=>({kind:'search',terms,table:'*',join:'',left:'',right:'',filters:[],group:[],metrics:[],
  sort:'',descending:false,limit:0,format:'none',explain:true})
const question='מה פרק הזמן להגשת החזר הוצאות נסיעה?'
const source='The travel reimbursement window is thirty days after return. Staff must provide receipts.'
async function desktop(){
  const input=fileURLToPath(new URL('../src/chat/dataTurn.ts',import.meta.url))
  const built=await rolldown({input,platform:'node',plugins:[{
    name:'search-refinement-native',resolveId:id=>id==='@tauri-apps/api/core'?'\0bridge':undefined,
    load:id=>id==='\0bridge'?'export class Channel{};export const invoke=(cmd,{message})=>globalThis.searchIPC(cmd,message)':undefined
  }]})
  const {output}=await built.generate({format:'es'})
  await built.close()
  return import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=search-refinement.mjs').toString('base64'))
}

async function workflow(t,alternate,ask=question,alter){
  const fixture=mkdtempSync(join(realpathSync(tmpdir()),'souldex-refine-'))
  const corpus=join(fixture,'source'),work=join(fixture,'work')
  mkdirSync(corpus,{mode:0o700});mkdirSync(work,{mode:0o700})
  writeFileSync(join(corpus,'travel.txt'),source)
  writeFileSync(join(corpus,'leave.txt'),'Holiday requests must have written manager approval.')
  const child=spawn(binary,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],{
    stdio:['pipe','pipe','ignore'],env:{...process.env,SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
  })
  child.stdin.on('error',()=>{})
  const done=new Promise(resolve=>child.once('close',resolve))
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  async function read(){
    for(;;){
      const {done,value}=await lines.next()
      assert.equal(done,false,'Native grant ended prematurely')
      const i=value.indexOf('SD_RESULT=')
      if(i>=0){
        const result=JSON.parse(value.slice(i+10))
        if(result.error)throw Error(result.error)
        return result
      }
    }
  }
  const calls=[],queries=[]
  try{
    const {grant,owner}=await read()
    const {analyzeData}=await desktop()
    globalThis.searchIPC=async(cmd,m)=>{
      if(cmd==='studio'&&m.op==='document_similarity')return null
      if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'normal'}
      assert.equal(cmd,'data')
      assert.equal(m.owner,owner)
      if(m.op==='query'){
        assert.deepEqual(m.sources,[grant.id])
        assert.deepEqual(m.versions,[grant.version])
        queries.push(m.plan)
      }
      child.stdin.write(JSON.stringify(m)+'\n')
      const {answer}=await read()
      return alter?.(m,answer,queries.length)??answer
    }
    const c={id:owner,policy:'off',datasets:[grant],messages:[{role:'user',content:ask,datasets:[grant]}],versions:[]}
    const answer=await analyzeData(c,'he',{signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:true,
      call:async(purpose,prompt)=>{
        calls.push(purpose)
        if(purpose==='data_plan')return JSON.stringify(calls.filter(x=>x==='data_plan').length===1?plan('החזר נסיעה'):alternate)
        if(purpose==='data_review')return JSON.stringify({findings:[{text:'The travel reimbursement window is thirty days after return.',ids:[1]}]})
        throw Error('Unexpected inference '+purpose)
      }})
    return {answer,calls,queries}
  }finally{
    delete globalThis.searchIPC
    child.stdin.end()
    assert.equal(await done,0)
    rmSync(fixture,{recursive:true,force:true})
  }
}

test('a zero-hit interpretive search is reformulated locally without changing scope; answer cites verified source',
  {skip:!binary&&'requires native data test binary',timeout:60000},async t=>{
  const {answer,calls,queries}=await workflow(t,plan('travel reimbursement receipts'))
  assert.equal(queries.length,2,answer.content)
  assert.deepEqual(queries.map(p=>p.terms),['החזר נסיעה','travel reimbursement receipts'])
  const scopes=queries.map(({terms,...scope})=>scope)
  assert.deepEqual(scopes[0],scopes[1])
  assert.ok(answer.data?.complete,answer.content)
  assert.equal(answer.data.verification.operations,2)
  assert.equal(answer.data.verification.searchRetry.initial.matched,'0')
  assert.ok(BigInt(answer.data.verification.searchRetry.alternate.matched)>0)
  assert.equal(answer.data.verification.searchRetry.status,'completed')
  assert.ok(answer.data.citations.some(c=>c.text.includes(source)))
  assert.match(answer.content,/\[S1\]|\bthirty days\b/)
  assert.deepEqual(calls.slice(0,2),['data_plan','data_plan'])
})
test('scope-changing model proposal is declined and the original zero-hit receipt is preserved',
  {skip:!binary&&'requires native data test binary',timeout:60000},async t=>{
  const {answer,calls,queries}=await workflow(t,{...plan('travel reimbursement'),table:'t1'})
  assert.equal(queries.length,1)
  assert.equal(answer.data?.matched,'0')
  assert.equal(answer.data.verification.searchRetry.status,'unchanged')
  assert.equal(answer.data.verification.searchRetry.alternate,undefined)
  assert.deepEqual(calls,['data_plan','data_plan'])
  assert.match(answer.content,/לא הצלחתי להשלים חיפוש חלופי/)
})
test('an explicitly quoted user phrase cannot be broadened into a semantic search',
  {skip:!binary&&'requires native data test binary',timeout:60000},async t=>{
  const {answer,calls,queries}=await workflow(t,plan('travel reimbursement'),'מה המקורות מציינים על הביטוי "החזר נסיעה"?')
  assert.equal(queries.length,1,answer.content)
  assert.equal(answer.data?.verification?.searchRetry,undefined)
  assert.equal(calls.filter(p=>p==='data_plan').length<=1,true)
})
test('a changed version on a reformulated search rejects the entire answer',
  {skip:!binary&&'requires native data test binary',timeout:60000},async t=>{
  const {answer,queries}=await workflow(t,plan('travel reimbursement'),question,(m,result,n)=>
    m.op==='query'&&n===2?{...result,version:'bad'}:result)
  assert.equal(queries.length,2)
  assert.equal(answer.data,undefined)
  assert.match(answer.content,/שונ[וה]|השתנ/)
})
