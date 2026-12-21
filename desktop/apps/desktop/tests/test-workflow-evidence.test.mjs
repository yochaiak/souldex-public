import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {test} from 'node:test'
import {build} from 'vite'

// The workflow, receipt validation, and executable proof are real. Only
// the Tauri transport to the shipped sandbox supervisor is substituted.
const bundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'test-workflow-ipc',enforce:'pre',
  resolveId(name){if(name==='@tauri-apps/api/core')return '\0test-workflow-ipc'},
  load(id){
    if(id==='\0test-workflow-ipc')return 'export class Channel{};export const invoke=(name,packet)=>globalThis.testWorkflowIPC(name,packet.message)'
  }
}],build:{write:false,minify:false,rollupOptions:{input:'src/chat/workflowCheck.ts',preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {checkWorkflow,workflowFor}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))
const source=await readFile(new URL('../scripts/execute-project.py',import.meta.url),'utf8')
async function runNative(files,command){
  const cwd=await mkdtemp('/private/tmp/.souldex-')
  try{
    for(const [name,body] of Object.entries(files))await writeFile(join(cwd,name),body)
    const child=spawn('/opt/homebrew/bin/python3.14',['-IBSu','-c',source],{
      cwd,env:{SOULDEX_NODE:process.execPath,HOME:cwd,TMPDIR:cwd},timeout:30000,stdio:['pipe','pipe','inherit']
    })
    const ended=once(child,'close')
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    try{
      child.stdin.write(JSON.stringify({op:'run',command})+'\n')
      const first=await lines.next()
      assert.equal(first.done,false)
      const result=JSON.parse(first.value)
      assert.equal(result.ok,result.exitCode===0)
      return result
    }finally{
      child.stdin.end()
      assert.deepEqual(await ended,[0,null])
      assert.equal((await lines.next()).done,true)
    }
  }finally{await rm(cwd,{recursive:true,force:true})}
}

const checks={ok:true,kind:'syntax',syntax:2,tests:0,errors:[]}
const plan=(...command)=>({kind:'library',command,usesModel:false,steps:[]})
const version=(files,plans)=>({files,executionPlan:plans.at(-1),executionSuite:plans})
function bridge(t){
  const runs=[]
  globalThis.testWorkflowIPC=async(name,q)=>{
    assert.equal(name,'studio')
    if(q.op==='runtime_end')return {ok:true}
    assert.equal(q.op,'execute')
    assert.equal(q.action,'run')
    const result=await runNative(q.files,q.command)
    runs.push({command:q.command,result})
    return result
  }
  t.after(()=>{delete globalThis.testWorkflowIPC})
  const run={signal:new AbortController().signal,model:'local',record(){},onInference(){},phase(){}}
  return {run,runs}
}

test('a skipped second unittest milestone cannot certify an otherwise successful project',async t=>{
  const ipc=bridge(t)
  const files={'calc.py':'def total(values): return sum(values)\n',
    'test_calc.py':`import unittest
import calc
class Values(unittest.TestCase):
    def test_total(self): self.assertEqual(calc.total([6,7]),13)
    @unittest.skipUnless(hasattr(calc,'average'),'Average unavailable')
    def test_average(self): self.assertEqual(calc.average([6,8]),7)
    def test_empty(self): self.assertEqual(calc.total([]),0)
`}
  const plans=['test_total','test_average','test_empty'].map(name=>plan('python','-m','unittest','test_calc.Values.'+name))
  const v=version(files,plans)
  const failed=await checkWorkflow(v,checks,ipc.run)
  assert.deepEqual(ipc.runs.slice(0,2).map(row=>row.result.exitCode),[0,0])
  assert.match(ipc.runs[1].result.output,/OK \(skipped=1\)/)
  assert.equal(failed.ok,false)
  assert.deepEqual(failed.workflows.map(w=>w.ok),[true,false])
  assert.deepEqual(failed.workflows.map(w=>w.receipts[0].testPasses),[1,0])
  assert.match(failed.workflow.issue,/did not verify any passing tests/)
  assert.equal(ipc.runs.length,2,'A subsequent milestone must not advance')
  assert.equal(workflowFor({...v,report:failed})?.status,'failed')
  const revised={...v,files:{...files,'calc.py':files['calc.py']+'def average(values): return total(values)/len(values)\n'}}
  const success=await checkWorkflow(revised,checks,ipc.run)
  assert.equal(success.ok,true)
  assert.deepEqual(success.workflows.map(w=>w.ok),[true,true,true])
  assert.deepEqual(success.workflows.map(w=>w.receipts[0].testPasses),[1,1,1])
  assert.equal(workflowFor({...revised,report:success})?.ok,true)
  // A previously successful exit by itself is insufficient on reload.
  for(const invalid of [undefined,0,-1,'1',1.5]){
    const old=structuredClone(success)
    old.workflows[0].receipts[0].testPasses=invalid
    assert.equal(workflowFor({...revised,report:old}),undefined)
  }
})

test('Node test runner skips and file-only synthetic passes cannot certify a milestone',async t=>{
  const ipc=bridge(t)
  const files={'real.test.cjs':`const {test}=require('node:test'),assert=require('node:assert/strict');test('sum',()=>assert.equal(1+2,3))\n`,
    'deferred.test.cjs':`const {test}=require('node:test');test.skip('pending',()=>{})\n`,
    'empty.test.cjs':'const value=1+2\n'}
  const first=plan('node','--test','real.test.cjs')
  for(const path of ['deferred.test.cjs','empty.test.cjs']){
    const v=version(files,[first,plan('node','--test',path)])
    const result=await checkWorkflow(v,checks,ipc.run)
    assert.equal(ipc.runs.at(-1).result.exitCode,0)
    assert.equal(result.ok,false)
    assert.deepEqual(result.workflows.map(w=>w.ok),[true,false])
    assert.deepEqual(result.workflows.map(w=>w.receipts[0].testPasses),[1,0])
  }
  const v=version(files,[first,plan('node','--test','real.test.cjs','deferred.test.cjs')])
  const valid=await checkWorkflow(v,checks,ipc.run)
  assert.equal(valid.ok,true)
  assert.deepEqual(valid.workflows.map(w=>w.receipts[0].testPasses),[1,1])
  assert.equal(workflowFor({...v,report:valid})?.ok,true)
})
