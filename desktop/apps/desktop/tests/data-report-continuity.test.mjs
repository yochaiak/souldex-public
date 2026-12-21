import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const python='/opt/homebrew/bin/python3.11'
const installed=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
const bundle=await rolldown({input:'report-continuity',platform:'node',plugins:[{
  name:'report-fixture',resolveId(id){if(id==='report-continuity'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0report-continuity')return 'export {execute} from '+JSON.stringify(join(root,'apps/desktop/src/chat/agent.ts'))+
      ';export {dataResumeTarget} from '+JSON.stringify(join(root,'apps/desktop/src/chat/dataResume.ts'))
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(name,{message})=>globalThis.reportIPC(name,message)'
  }
}]})
const built=await bundle.generate({format:'es'});await bundle.close()
const {execute,dataResumeTarget}=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'))
const question='Investigate the amount values with separately measured calculations and prepare a PDF report.'
const first='SELECT count(*) AS n FROM t0'
const second='SELECT sum(amount) AS total FROM t0'
const third='SELECT min(amount) AS minimum FROM t0'

function fixture(t,{three=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'souldex-report-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cache=join(dir,'cache'),scratch=join(dir,'scratch');mkdirSync(cache);mkdirSync(scratch)
  const body='region,amount\nA,2\nB,7\n'
  const file={id:'fixture',name:'values.csv',path:join(dir,'values.csv'),bytes:Buffer.byteLength(body),version:createHash('sha256').update(body).digest('hex')}
  writeFileSync(file.path,body)
  const ref={id:'c'.repeat(32),version:'d'.repeat(64),name:'values.csv',bytes:file.bytes,files:1,formats:{csv:1}}
  let c={id:'a'.repeat(32),model:'fixture',policy:'off',datasets:[ref],versions:[],messages:[]}
  const invoked=[],checkpoints=[]
  let receipt={},controller,blocked=true,verification=false,abortWrite=false,failWrite=false,stopQuery=false,stopThird=false,stopReview=false,brokerVersion,reviewFailure,badReview=false
  const artifacts=new Map()
  const native=(m)=>{
    const boot="import sys,runpy;sys.path.extend(sys.argv[1:]);runpy.run_module('data_worker',run_name='__main__')"
    const out=execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),join(root,'.private/data-1'),join(root,'.private/office-1')],
      {cwd:dir,encoding:'utf8',timeout:8000,input:JSON.stringify({...m,files:[file],version:ref.version,cache,scratch,threads:1,memory:128<<20,maxSpill:64<<20})})
    for(const line of out.trim().split('\n')){const frame=JSON.parse(line);if(frame.error)throw Error(frame.error);if(frame.result)return frame.result}
    throw Error('Missing worker result')
  }
  globalThis.isTauri=true
  globalThis.reportIPC=async(cmd,m)=>{
    invoked.push({cmd,...structuredClone(m)})
    if(cmd==='studio'&&m.op==='capabilities')return {version:'1',platform:'fixture',tools:{data:true,office:true}}
    if(cmd==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
    if(cmd==='infer'&&m.op==='models')return {models:['fixture']}
    if(cmd==='infer'&&m.op==='generate'){
      if(m.purpose==='data_step'){
        const text=m.messages.at(-1).content
        const next=three&&/Next operation 3\./.test(text)?third:/Next operation 2\./.test(text)?second:first
        return {type:'done',text:JSON.stringify({action:next===first||three&&next===second?'explore':'finish',
          title:next===first?'Count rows':next===second?'Sum amount':'Minimum amount',sql:next,program:'',terms:''}),inputTokens:1,outputTokens:1}
      }
      if(m.purpose==='data_conclude'){
        if(stopReview){controller.abort();throw Error('fixture review stop')}
        if(reviewFailure)return {type:'error',error:reviewFailure,inputTokens:1,outputTokens:0}
        return {type:'done',text:JSON.stringify({findings:[{text:badReview?'The total was 999.':three?'The minimum was 2.':'The total was 9.',steps:[three?3:2],ids:[]}]}),inputTokens:1,outputTokens:1}
      }
      assert.fail('Unexpected inference '+m.purpose)
    }
    if(cmd==='studio'&&m.op==='write_document'){
      if(failWrite)throw Error('studio_document_render')
      if(m.format==='xlsx'){
        const bytes=execFileSync(python,['-IBS',join(root,'apps/desktop/scripts/write-office.py'),join(root,'.private/office-1'),'xlsx'],
          {cwd:dir,timeout:10000,input:JSON.stringify({title:m.title,blocks:m.blocks})})
        const path=join(dir,m.version+'.xlsx');writeFileSync(path,bytes)
        artifacts.set(m.version,path)
        if(abortWrite)controller.abort()
        return {name:'Data analysis.xlsx',bytes:bytes.length,hash:createHash('sha256').update(bytes).digest('hex')}
      }
      if(abortWrite)controller.abort()
      return {name:'Data analysis.'+m.format,bytes:200,hash:'b'.repeat(64)}
    }
    if(cmd==='studio'&&m.op==='verify_document')return {matches:verification&&(!artifacts.has(m.version)||createHash('sha256').update(readFileSync(artifacts.get(m.version))).digest('hex')===m.hash)}
    if(cmd==='context_state')return {ok:false}
    assert.equal(cmd,'data')
    if(m.op==='stop')return
    assert.deepEqual(m.sources,[ref.id]);assert.deepEqual(m.versions,[ref.version])
    if(m.op==='list')return brokerVersion?c.datasets.map(r=>({...r,version:brokerVersion})):c.datasets
    if(m.op==='query'&&m.plan.sql===second){
      if(stopQuery){controller.abort();throw Error('fixture stop')}
      if(blocked)throw Error('data_memory')
    }
    if(m.op==='query'&&m.plan.sql===third&&stopThird){controller.abort();throw Error('fixture third stop')}
    return native(m)
  }
  t.after(()=>{delete globalThis.isTauri;delete globalThis.reportIPC})
  const ask=async(text,{stop=false}={})=>{
    controller=new AbortController();receipt={}
    const user={id:'q'+c.messages.length,role:'user',content:text,datasets:structuredClone(c.datasets),localOnly:true}
    c.messages.push(user)
    let result,state='done'
    try{
      result=await execute(c,'en',{signal:controller.signal,phase(){},delta(){},installed:['fixture'],evidence:d=>Object.assign(receipt,d),
        savePlan:async()=>checkpoints.push(structuredClone(receipt))})
    }catch(error){if(!stop)throw error;assert.equal(error.name,'AbortError');state='stopped';result={}}
    c.messages.push({...receipt,...result,role:'assistant',model:c.model,id:'a'+c.messages.length,state})
    c=JSON.parse(JSON.stringify(c))
    return {...receipt,...result}
  }
  return {ask,invoked,checkpoints,artifacts,unblock(){blocked=false;stopQuery=false;stopThird=false},verify(){verification=true},abortWrite(){abortWrite=true},failWrite(v=true){failWrite=v},stopQuery(){stopQuery=true},stopThird(){stopThird=true},stopReview(v=true){stopReview=v},brokerVersion(v){brokerVersion=v},
    reviewFailure(v){reviewFailure=v},badReview(v=true){badReview=v},
    get conversation(){return c},set conversation(value){c=value}}
}

test('a paused investigation never exports the partial file; completion includes every earlier measurement and retries only the saved report',{skip:!installed},async t=>{
  const f=fixture(t)
  const paused=await f.ask(question)
  assert.equal(paused.data.investigation.steps.length,1)
  assert.equal(paused.data.complete,false)
  assert.equal(paused.writing,undefined)
  assert(!f.invoked.some(m=>m.op==='write_document'))
  f.unblock();f.invoked.length=0
  const completed=await f.ask('Continue')
  assert.equal(completed.data.complete,true)
  assert.equal(completed.data.investigation.offset,1)
  assert.equal(completed.writing,undefined)
  const prepared=f.invoked.find(m=>m.op==='write_document')
  assert.ok(prepared)
  const draft=completed.data.pendingReport
  assert.ok(draft)
  assert.match(draft.body,/Q1 · Count rows/)
  assert.match(draft.body,/Q2 · Sum amount/)
  assert.match(draft.body,/\| 2 \|/)
  assert.match(draft.body,/\| 9(?:\.0+)? \|/)
  assert.equal(f.invoked.filter(m=>m.op==='query').length,1)
  assert.ok(f.checkpoints.some(r=>r.data?.pendingReport?.artifact))
  // Stale/tampered drafts and altered original grants never publish or
  // verify a file from an unrelated report task.
  const original=structuredClone(f.conversation)
  for(const mutate of [c=>c.messages.at(-1).data.pendingReport.body+='tampered',
    c=>c.messages[0].content='Prepare a different PDF report.',c=>c.messages.at(-1).data.rows[0][0]='999',
    c=>c.messages.at(-1).data.pendingReport.artifact.hash='e'.repeat(64),
    c=>c.id='e'.repeat(32),c=>c.datasets[0].version='e'.repeat(64)]){
    f.conversation=structuredClone(original);mutate(f.conversation)
    f.invoked.length=0
    const stale=await f.ask('Continue')
    assert.equal(stale.writing,undefined,String(mutate))
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'||m.op==='verify_document'),String(mutate))
  }
  f.conversation=original
  f.invoked.length=0;f.verify()
  const repaired=await f.ask('Continue')
  assert.equal(repaired.writing.format,'pdf')
  assert.equal(repaired.writing.body,draft.body)
  assert.equal(repaired.data.pendingReport,undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,1)
})


test('user stops during a query and then a real workbook write; exact checkpoints restore both interrupted stages',{skip:!installed},async t=>{
  const f=fixture(t)
  f.stopQuery()
  const paused=await f.ask('Investigate the amount values with separate calculations and export a spreadsheet.',{stop:true})
  assert.equal(paused.data.investigation.steps.length,1)
  assert.equal(paused.data.complete,false)
  assert.ok(paused.data.investigation.checkpoint)
  assert.equal(paused.data.verification.operations,1)
  assert.equal(f.conversation.messages.at(-1).state,'stopped')
  assert(!f.invoked.some(m=>m.op==='write_document'))
  f.unblock();f.abortWrite();f.invoked.length=0
  const prepared=await f.ask('Continue',{stop:true})
  assert.equal(prepared.data.complete,true)
  assert.equal(prepared.data.investigation.offset,1)
  assert.ok(prepared.data.pendingReport.artifact)
  const draft=structuredClone(prepared.data.pendingReport)
  assert.equal(draft.format,'xlsx')
  assert.match(draft.body,/Q1 · Count rows/)
  assert.match(draft.body,/Q2 · Sum amount/)
  assert.equal(f.invoked.filter(m=>m.op==='query').length,1)
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,0)
  assert.equal(f.conversation.messages.at(-1).state,'stopped')
  // The already-written workbook is a real ZIP/OOXML artifact. Independently
  // read both segment values using the existing local Office dependency.
  const path=f.artifacts.get(draft.artifact.id)
  assert.ok(path)
  const code="import sys;sys.path.append(sys.argv[1]);from openpyxl import load_workbook;book=load_workbook(sys.argv[2],read_only=True,data_only=True); print(list(value for ws in book for row in ws.values for value in row if value is not None))"
  const values=execFileSync(python,['-IBS','-c',code,join(root,'.private/office-1'),path],{encoding:'utf8',timeout:10000})
  assert.match(values,/\b2\b/)
  assert.match(values,/\b9\b/)
  assert.match(values,/Q1 · Count rows/)
  assert.match(values,/Q2 · Sum amount/)
  f.verify();f.invoked.length=0
  const finished=await f.ask('Continue the report')
  assert.equal(finished.writing.format,'xlsx')
  assert.equal(finished.writing.id,draft.artifact.id)
  assert.equal(finished.writing.hash,draft.artifact.hash)
  assert.equal(finished.writing.body,draft.body)
  assert.equal(finished.data.pendingReport,undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,1)
})

test('an interrupted ordinary investigation reloads its verified checkpoint and runs only the remaining query',{skip:!installed},async t=>{
  const f=fixture(t)
  f.stopQuery()
  const paused=await f.ask('Investigate the amount values with separately measured calculations.',{stop:true})
  assert.equal(paused.data?.plan.format,'none')
  assert.equal(paused.data.investigation.steps.length,1)
  assert.equal(paused.data.investigation.steps[0].rows[0][0],'2')
  assert.equal(paused.data.complete,false)
  assert.equal(paused.data.verification.operations,1)
  assert.ok(paused.data.investigation.checkpoint)
  assert.ok(f.checkpoints.some(r=>r.data?.investigation?.checkpoint))
  assert.equal(f.conversation.messages.at(-1).state,'stopped')
  assert.equal(paused.writing,undefined)

  // A saved progress point belongs to this conversation and exact source
  // version, and an unrelated intervening objective ends the continuation.
  const original=structuredClone(f.conversation)
  for(const mutate of [
    c=>c.datasets[0].version='e'.repeat(64),
    c=>c.datasets[0].live=true,
    c=>{c.id='e'.repeat(32);c.origin={id:'a'.repeat(32)}},
    c=>c.messages.push({id:'unrelated',role:'user',content:'A different question',
      datasets:structuredClone(c.datasets),localOnly:true},
      {id:'unrelated-answer',role:'assistant',content:'An unrelated answer',state:'done'})
  ]){
    f.conversation=structuredClone(original);mutate(f.conversation)
    f.invoked.length=0
    const rejected=await f.ask('Continue')
    assert.match(rejected.content,/No paused investigation/)
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='write_document'),String(mutate))
  }
  f.conversation=original

  // The first resumed attempt stops before accepting another operation.
  // It must not erase the earlier durable checkpoint.
  f.invoked.length=0
  const retry=await f.ask('Continue',{stop:true})
  assert.equal(retry.data,undefined)
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[second])
  f.unblock();f.invoked.length=0
  const completed=await f.ask('Continue')
  assert.equal(completed.data.complete,true)
  assert.equal(completed.data.investigation.offset,1)
  assert.equal(completed.data.investigation.steps.length,1)
  assert.equal(Number(completed.data.investigation.steps[0].rows[0][0]),9)
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[second])
  assert.equal(completed.writing,undefined)
  assert(!f.invoked.some(m=>m.op==='write_document'||m.op==='verify_document'))
})

test('a user-stopped terminal evidence review retains both verified operations without repeating any query',{skip:!installed},async t=>{
  const f=fixture(t)
  f.unblock();f.stopReview()
  const paused=await f.ask('Investigate the amount values with separately measured calculations.',{stop:true})
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[first,second])
  assert.equal(paused.data?.complete,false)
  assert.deepEqual(paused.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert.equal(paused.data.verification.operations,2)
  assert.ok(paused.data.pendingReview)
  assert.equal(paused.data.verification.review,undefined)
  assert.equal(f.conversation.messages.at(-1).state,'stopped')
  assert.match(paused.data.warnings[0],/review/i)

  const original=structuredClone(f.conversation)
  for(const mutate of [
    c=>c.datasets[0].version='e'.repeat(64),
    c=>c.datasets[0].live=true,
    c=>c.messages[0].content='Investigate a different metric.',
    c=>c.messages.at(-1).data.rows[0][0]='99',
    c=>c.messages.at(-1).data.pendingReview.parts.push('Altered result'),
    c=>{c.id='e'.repeat(32);c.origin={id:'a'.repeat(32)}},
    c=>c.messages.push({id:'other',role:'user',content:'Other question',datasets:structuredClone(c.datasets),localOnly:true},
      {id:'other-answer',role:'assistant',state:'done',content:'Other answer'})
  ]){
    f.conversation=structuredClone(original);mutate(f.conversation)
    f.invoked.length=0
    const rejected=await f.ask('Continue')
    assert.equal(rejected.data,undefined,String(mutate))
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'),String(mutate))
  }
  f.conversation=structuredClone(original)
  f.brokerVersion('e'.repeat(64));f.invoked.length=0
  const revoked=await f.ask('Continue')
  assert.equal(revoked.data,undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  assert(f.invoked.some(m=>m.op==='list'))
  f.brokerVersion(undefined);f.conversation=original
  f.invoked.length=0
  const pausedAgain=await f.ask('Continue',{stop:true})
  assert.equal(pausedAgain.data.complete,false)
  assert.ok(pausedAgain.data.pendingReview)
  assert.equal(pausedAgain.data.investigation.steps.length,2)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'))
  f.stopReview(false);f.invoked.length=0
  const completed=await f.ask('Continue')
  assert.equal(completed.data.complete,true)
  assert.equal(completed.data.pendingReview,undefined)
  assert.equal(completed.data.verification.operations,2)
  assert.equal(completed.data.verification.review.accepted,1)
  assert.deepEqual(completed.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert.match(completed.content,/9/)
})

test('terminal review for an explicit workbook resumes the accepted analysis and verifies the saved file without rewriting',{skip:!installed},async t=>{
  const f=fixture(t)
  f.unblock();f.stopReview()
  const paused=await f.ask('Investigate the amount values with separately measured calculations and export a spreadsheet.',{stop:true})
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[first,second])
  assert.equal(paused.data.complete,false)
  assert.deepEqual(paused.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert.equal(paused.data.verification.operations,2)
  assert.equal(paused.data.plan.format,'xlsx')
  assert.ok(paused.data.pendingReview)
  assert.equal(paused.data.pendingReport,undefined)
  assert.equal(dataResumeTarget(f.conversation)?.kind,'review')
  assert(!f.invoked.some(m=>m.op==='write_document'||m.op==='verify_document'))

  const original=structuredClone(f.conversation)
  for(const mutate of [
    c=>c.messages[0].content='Investigate the amount values with separately measured calculations.',
    c=>c.messages[0].content='Investigate the amount values with separately measured calculations and prepare a PDF report.',
    c=>c.messages.at(-1).data.pendingReview.tally='Changed count',
    c=>c.messages.at(-1).data.plan.format='pdf',
    c=>c.datasets[0].version='e'.repeat(64)
  ]){
    f.conversation=structuredClone(original);mutate(f.conversation)
    f.invoked.length=0
    const rejected=await f.ask('Continue')
    assert.equal(rejected.data,undefined,String(mutate))
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'||m.op==='verify_document'),String(mutate))
  }
  f.conversation=structuredClone(original)
  f.brokerVersion('e'.repeat(64));f.invoked.length=0
  const revoked=await f.ask('Continue')
  assert.equal(revoked.data,undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'||m.op==='verify_document'))
  assert(f.invoked.some(m=>m.op==='list'))
  f.brokerVersion(undefined);f.conversation=original

  // Stop once again during review, ensuring the new turn itself can be reloaded.
  f.invoked.length=0
  const pausedAgain=await f.ask('Continue',{stop:true})
  assert.ok(pausedAgain.data.pendingReview)
  assert.equal(pausedAgain.data.complete,false)
  assert.deepEqual(pausedAgain.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))

  f.stopReview(false);f.abortWrite();f.invoked.length=0
  const prepared=await f.ask('Continue',{stop:true})
  assert.equal(prepared.data.complete,true)
  assert.equal(prepared.data.pendingReview,undefined)
  assert.equal(prepared.data.verification.review.accepted,1)
  const draft=structuredClone(prepared.data.pendingReport)
  assert.equal(draft.format,'xlsx')
  assert.ok(draft.artifact)
  assert.equal(dataResumeTarget(f.conversation)?.kind,'report')
  assert.match(draft.body,/Q1 · Count rows/)
  assert.match(draft.body,/Q2 · Sum amount/)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='verify_document'))
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert.equal(f.invoked.filter(m=>m.op==='write_document').length,1)
  const path=f.artifacts.get(draft.artifact.id)
  assert.ok(path)
  const code="import sys;sys.path.append(sys.argv[1]);from openpyxl import load_workbook;book=load_workbook(sys.argv[2],read_only=True,data_only=True);print(list(value for ws in book for row in ws.values for value in row if value is not None))"
  const values=execFileSync(python,['-IBS','-c',code,join(root,'.private/office-1'),path],{encoding:'utf8',timeout:10000})
  assert.match(values,/\b2\b/)
  assert.match(values,/\b9\b/)
  assert.match(values,/Q1 · Count rows/)
  assert.match(values,/Q2 · Sum amount/)

  f.verify();f.invoked.length=0
  const finished=await f.ask('Continue the report')
  assert.equal(finished.writing.format,'xlsx')
  assert.equal(finished.writing.id,draft.artifact.id)
  assert.equal(finished.writing.hash,draft.artifact.hash)
  assert.equal(finished.writing.body,draft.body)
  assert.equal(finished.data.complete,true)
  assert.equal(finished.data.pendingReport,undefined)
  assert.equal(dataResumeTarget(f.conversation),undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,1)
})

test('an exhausted model pressure recovery leaves an honest, resumable terminal review on a completed turn',{skip:!installed},async t=>{
  const f=fixture(t)
  f.unblock();f.reviewFailure('data_model_pressure')
  const paused=await f.ask('Investigate the amount values with separately measured calculations.')
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[first,second])
  assert.equal(paused.data.complete,false)
  assert.equal(paused.data.pendingReview.deferred,'data_model_pressure')
  assert.equal(paused.data.verification.operations,2)
  assert.equal(paused.data.verification.review,undefined)
  assert.deepEqual(paused.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert.equal(f.conversation.messages.at(-1).state,'done')
  assert.equal(dataResumeTarget(f.conversation)?.kind,'review')
  assert.match(paused.content,/memory/)
  assert.match(paused.content,/continue/i)
  assert.match(paused.content,/9/)
  assert.equal(f.invoked.filter(m=>m.op==='data_pressure').length,1)
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert(!f.invoked.some(m=>m.op==='write_document'))

  const original=structuredClone(f.conversation)
  for(const mutate of [
    c=>delete c.messages.at(-1).data.pendingReview.deferred,
    c=>c.messages.at(-1).data.pendingReview.deferred='data_model_stalled',
    c=>c.messages.at(-1).data.pendingReview.deferred='context_limit',
    c=>c.messages.at(-1).data.investigation.steps[0].rows[0][0]='22',
    c=>c.messages[0].content='Investigate another measure.',
    c=>c.datasets[0].version='e'.repeat(64)
  ]){
    f.conversation=structuredClone(original);mutate(f.conversation)
    f.invoked.length=0
    const rejected=await f.ask('Continue')
    assert.equal(rejected.data,undefined,String(mutate))
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'),String(mutate))
  }
  f.conversation=structuredClone(original)
  f.brokerVersion('e'.repeat(64));f.invoked.length=0
  const revoked=await f.ask('Continue')
  assert.equal(revoked.data,undefined)
  assert(f.invoked.some(m=>m.op==='list'))
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  f.brokerVersion(undefined);f.conversation=original

  for(const reason of ['data_model_stalled','data_model_interrupted']){
    f.reviewFailure(reason);f.invoked.length=0
    const deferred=await f.ask('Continue')
    assert.equal(deferred.data.complete,false)
    assert.equal(deferred.data.pendingReview.deferred,reason)
    assert.deepEqual(deferred.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
    assert.equal(dataResumeTarget(f.conversation)?.kind,'review')
    assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
  }

  f.reviewFailure(undefined);f.invoked.length=0
  const completed=await f.ask('Continue')
  assert.equal(completed.data.complete,true)
  assert.equal(completed.data.pendingReview,undefined)
  assert.equal(completed.data.verification.review.accepted,1)
  assert.deepEqual(completed.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert.equal(dataResumeTarget(f.conversation),undefined)
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
})

test('nontransient unsupported review claims still abstain without an unfinished review marker',{skip:!installed},async t=>{
  const f=fixture(t)
  f.unblock();f.badReview()
  const done=await f.ask('Investigate the amount values with separately measured calculations.')
  assert.equal(done.data.complete,true)
  assert.equal(done.data.pendingReview,undefined)
  assert.ok(done.data.verification.review.rejected)
  assert.equal(dataResumeTarget(f.conversation),undefined)
  assert(!done.content.includes('999'))
})

test('a timed-out formatted review still publishes the requested verified calculations once',{skip:!installed},async t=>{
  const f=fixture(t)
  f.unblock();f.reviewFailure('data_model_stalled');f.verify()
  const done=await f.ask('Investigate the amount values with separately measured calculations and export a spreadsheet.')
  assert.equal(done.data.complete,true)
  assert.equal(done.data.pendingReview,undefined)
  assert.equal(done.data.pendingReport,undefined)
  assert.deepEqual(done.data.investigation.steps.map(s=>Number(s.rows[0][0])),[2,9])
  assert.match(done.content,/stopped responding/)
  assert.equal(done.writing.format,'xlsx')
  assert.ok(f.artifacts.has(done.writing.id))
  assert.equal(dataResumeTarget(f.conversation),undefined)
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert.equal(f.invoked.filter(m=>m.op==='write_document').length,1)
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,1)
})

test('a final workbook review preserves two earlier calculation segments and the final operation across repeated interruptions',{skip:!installed},async t=>{
  const f=fixture(t,{three:true})
  f.stopQuery()
  const firstPart=await f.ask('Investigate the amount values with separately measured calculations and export a spreadsheet.',{stop:true})
  assert.equal(firstPart.data.investigation.steps[0].rows[0][0],'2')
  f.unblock();f.stopThird()
  const secondPart=await f.ask('Continue',{stop:true})
  assert.equal(secondPart.data.investigation.offset,1)
  assert.equal(Number(secondPart.data.investigation.steps[0].rows[0][0]),9)
  f.unblock();f.stopReview();f.invoked.length=0
  const finalPart=await f.ask('Continue',{stop:true})
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[third])
  assert.equal(finalPart.data?.investigation?.offset,2)
  assert.equal(finalPart.data.complete,false)
  assert.equal(Number(finalPart.data.investigation.steps[0].rows[0][0]),2)
  assert.match(finalPart.data.pendingReview.chain,/^[a-f0-9]{64}$/)
  assert.equal(finalPart.data.pendingReport,undefined)
  assert.equal(dataResumeTarget(f.conversation)?.kind,'review')
  assert(!f.invoked.some(m=>m.op==='write_document'))

  const original=structuredClone(f.conversation)
  for(const mutate of [
    c=>c.messages[1].data.investigation.steps[0].rows[0][0]='55',
    c=>c.messages[3].data.rows[0][0]='88',
    c=>c.messages[3].data.investigation.offset=0,
    c=>c.messages[3].id='changed-answer',
    c=>c.messages[2].id='changed-turn',
    c=>c.messages[2].content='Different objective',
    c=>c.messages[0].content='Investigate the values and prepare a PDF report.',
    c=>c.messages[2].datasets[0].version='e'.repeat(64),
    c=>c.messages.at(-1).data.pendingReview.chain='e'.repeat(64),
    c=>c.messages.splice(4,0,{id:'other',role:'user',content:'Unrelated',datasets:structuredClone(c.datasets),localOnly:true},
      {id:'other-answer',role:'assistant',content:'Other answer',state:'done'})
  ]){
    f.conversation=structuredClone(original);mutate(f.conversation);f.invoked.length=0
    const rejected=await f.ask('Continue')
    assert.equal(rejected.data,undefined,String(mutate))
    assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'||m.op==='verify_document'),String(mutate))
  }
  f.conversation=structuredClone(original)
  f.brokerVersion('e'.repeat(64));f.invoked.length=0
  const revoked=await f.ask('Continue')
  assert.equal(revoked.data,undefined)
  assert(f.invoked.some(m=>m.op==='list'))
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'||m.op==='verify_document'))
  f.brokerVersion(undefined);f.conversation=original

  f.invoked.length=0
  const interrupted=await f.ask('Continue',{stop:true})
  assert.equal(interrupted.data.pendingReview.chain,finalPart.data.pendingReview.chain)
  assert.equal(interrupted.data.investigation.offset,2)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
  f.stopReview(false);f.abortWrite();f.invoked.length=0
  const prepared=await f.ask('Continue',{stop:true})
  assert.equal(prepared.data.pendingReview,undefined)
  assert.equal(prepared.data.verification.review.accepted,1)
  const draft=structuredClone(prepared.data.pendingReport)
  assert.equal(draft.format,'xlsx')
  assert.match(draft.body,/Q1 · Count rows/)
  assert.match(draft.body,/Q2 · Sum amount/)
  assert.match(draft.body,/Q3 · Minimum amount/)
  assert.match(prepared.data.pendingReport.response,/\[Q3\]/)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'))
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert.equal(f.invoked.filter(m=>m.op==='write_document').length,1)
  const path=f.artifacts.get(draft.artifact.id)
  assert.ok(path)
  const code="import sys;sys.path.append(sys.argv[1]);from openpyxl import load_workbook;book=load_workbook(sys.argv[2],read_only=True,data_only=True);print(list(value for ws in book for row in ws.values for value in row if value is not None))"
  const values=execFileSync(python,['-IBS','-c',code,join(root,'.private/office-1'),path],{encoding:'utf8',timeout:10000})
  assert.match(values,/Q1 · Count rows/)
  assert.match(values,/Q2 · Sum amount/)
  assert.match(values,/Q3 · Minimum amount/)
  assert.match(values,/\b9\b/)
  f.verify();f.invoked.length=0
  const finished=await f.ask('Continue the report')
  assert.equal(finished.writing.id,draft.artifact.id)
  assert.equal(finished.writing.hash,draft.artifact.hash)
  assert.equal(finished.writing.body,draft.body)
  assert.equal(finished.data.pendingReport,undefined)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.op==='generate'||m.op==='write_document'))
  assert.equal(f.invoked.filter(m=>m.op==='verify_document').length,1)
})

test('a segmented ordinary investigation defers a transient final review and continues without repeating its final query',{skip:!installed},async t=>{
  const f=fixture(t)
  f.stopQuery()
  await f.ask('Investigate the amount values with separately measured calculations.',{stop:true})
  f.unblock();f.reviewFailure('data_model_stalled');f.invoked.length=0
  const deferred=await f.ask('Continue')
  assert.equal(deferred.data.complete,false)
  assert.equal(deferred.data.investigation.offset,1)
  assert.equal(Number(deferred.data.investigation.steps[0].rows[0][0]),9)
  assert.equal(deferred.data.pendingReview.deferred,'data_model_stalled')
  assert.match(deferred.data.pendingReview.chain,/^[a-f0-9]{64}$/)
  assert.equal(dataResumeTarget(f.conversation)?.kind,'review')
  assert.deepEqual(f.invoked.filter(m=>m.op==='query').map(m=>m.plan.sql),[second])
  f.reviewFailure('data_model_interrupted');f.invoked.length=0
  const deferredAgain=await f.ask('Continue')
  assert.equal(deferredAgain.data.pendingReview.chain,deferred.data.pendingReview.chain)
  assert.equal(deferredAgain.data.pendingReview.deferred,'data_model_interrupted')
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
  f.reviewFailure(undefined);f.invoked.length=0
  const completed=await f.ask('Continue')
  assert.equal(completed.data.complete,true)
  assert.equal(completed.data.investigation.offset,1)
  assert.equal(completed.data.pendingReview,undefined)
  assert.equal(completed.data.verification.review.accepted,1)
  assert.match(completed.content,/\[Q2\]/)
  assert.equal(f.invoked.filter(m=>m.purpose==='data_conclude').length,1)
  assert(!f.invoked.some(m=>m.op==='query'||m.op==='inspect'||m.purpose==='data_step'||m.purpose==='data_plan'||m.op==='write_document'))
})
