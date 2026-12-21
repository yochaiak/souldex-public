import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

const compiler=await rolldown({platform:'node',input:'draft',plugins:[{
  name:'draft-continuity',
  resolveId(id){if(id==='draft'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0draft')return ['agent','projectWork'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(op,{message})=>globalThis.draftIPC(op,message)'
  }
}]})
const bundle=await compiler.generate({format:'es'})
await compiler.close()
const {execute,resumable}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))

// Inference and storage are scripted to reproduce the interruption. The
// saved workflow executes through the shipping supervisor in a fresh sandbox.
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

const goal='Build a Python CLI project that reports the combined length of the supplied walking routes.'
const plan={summary:'Combined route length',execution:{kind:'command',usesModel:false,command:['python','routes.py','8','14','17'],steps:[]},
  files:[{path:'total.py',purpose:'Calculate the combined length using total(values).'},
    {path:'routes.py',purpose:'Parse route lengths as integers and print total(values).'}]}
const draft={'total.py':'def total(values):\n    return subtotal(values)\n',
  'routes.py':'from sys import argv\nfrom total import total\nprint(total(map(int, argv[1:])))\n'}
const clone=value=>JSON.parse(JSON.stringify(value))
const ask=(c,content,fields={})=>({...c,messages:[...c.messages,{id:'u'+c.messages.length,role:'user',
  mode:'auto',attachments:[],inputVersion:c.selected,content,...fields}]})

function harness(t){
  const calls=[],runs=[],commits=new Map()
  let repair=false
  globalThis.draftIPC=async(op,m)=>{
    if(op==='infer'&&m.op==='models')return {models:['local']}
    if(op==='infer'&&m.op==='generate'){
      const text=m.messages.at(-1).content
      calls.push({purpose:m.purpose,text})
      let value
      switch(m.purpose){
        case 'route':value={action:'project',scope:'structure',goal};break
        case 'project_manifest':value=plan;break
        case 'project_file':{
          const path=/Write only "([^"]+)"/.exec(text)?.[1]
          value=path?draft[path]:'';break
        }
        case 'project_patch':
          value=repair?{edits:[{find:'subtotal(values)',content:'sum(values)'}]}:{edits:[]};break
        case 'project_replan':value={path:'total.py',purpose:'Correct the actual length calculation.'};break
        default:assert.fail('Unexpected generation '+m.purpose)
      }
      return {type:'done',text:typeof value==='string'?value:JSON.stringify(value),inputTokens:8,outputTokens:4,truncated:false}
    }
    assert.equal(op,'studio')
    if(m.op==='execute'&&m.action==='discover')return {ok:true,exitCode:0,output:'',elapsedMs:1,tools:{},packages:[]}
    if(m.op==='execute'&&m.action==='run'){
      assert.deepEqual(m.command,plan.execution.command)
      const result=await runNative(m.files,m.command)
      runs.push(result)
      return result
    }
    if(m.op==='runtime_end')return {}
    if(m.op==='check')return {ok:true,kind:'syntax',syntax:2,tests:0,errors:[]}
    if(m.op==='commit'){
      commits.set(m.version,clone(m.files))
      return {matches:true,path:'saved'}
    }
    if(m.op==='verify'){
      assert.deepEqual(m.files,commits.get(m.version))
      return {matches:true}
    }
    assert.fail('Unexpected operation '+m.op)
  }
  t.after(()=>{delete globalThis.draftIPC})
  async function turn(c,{stop=false}={}){
    const controller=new AbortController()
    const reply={id:'a'+c.messages.length,role:'assistant',model:c.model,calls:[],content:''}
    try{
      const result=await execute(c,'en',{signal:controller.signal,phase(){},delta(){},
        onCall:row=>reply.calls.push(row),evidence:row=>Object.assign(reply,row),
        checkpoint:async files=>{reply.draftFiles=files;if(stop)controller.abort()}})
      assert.ok(!stop,'Expected an interrupted checkpoint')
      Object.assign(reply,{state:'done',content:result.content,version:result.version?.id,
        taskStatusOf:result.taskStatusOf,inputTokens:result.inputTokens,outputTokens:result.outputTokens})
      delete reply.draftFiles
      if(result.version)c={...c,selected:result.version.id,project:true,versions:[...c.versions,result.version]}
    }catch(error){
      if(!stop||error.name!=='AbortError')throw error
      reply.state='stopped'
      assert.ok(reply.filePlan&&reply.draftFiles)
    }
    return clone({...c,messages:[...c.messages,reply]})
  }
  return {calls,runs,turn,enableRepair(){repair=true}}
}

const fresh=()=>({id:'routes',title:'Walking routes',model:'local',policy:'off',versions:[],messages:[]})
test('an unverified single-workflow draft retains its original objective and command across save and pause',async t=>{
  const h=harness(t)
  const failed=await h.turn(ask(fresh(),goal))
  const version=failed.versions.at(-1)
  assert.equal(version.report.ok,false)
  assert.equal(version.pendingMilestones,undefined)
  assert.match(h.runs[0].output,/NameError/)
  assert.equal(h.runs[0].exitCode,1)
  const initialStatus=await h.turn(ask(failed,"What's the status?"))
  assert.match(initialStatus.messages.at(-1).content,/cannot confirm/)
  assert.equal(resumable(ask(initialStatus,'Resume the project')),true)
  const status=await h.turn(ask(initialStatus,'From now on reply only in English.'))
  assert.equal(status.messages.at(-1).taskStatusOf,failed.messages.at(-1).id)
  assert.equal(status.messages.at(-1).inputTokens,0)
  assert.equal(resumable(ask(status,'Continue')),true)
  assert.equal(resumable(ask(status,'Add a map view')),false)
  assert.equal(resumable(ask(status,'Continue',{mode:'chat'})),false)
  assert.equal(resumable(ask(status,'Continue',{attachments:[{name:'notes.txt',text:'Other work'}]})),false)
  const unrelated=ask(status,'How do postal stamps work?')
  unrelated.messages.push({id:'other',role:'assistant',model:unrelated.model,state:'done',content:'Postal stamps show payment.'})
  assert.equal(resumable(ask(unrelated,'Continue')),false)
  assert.equal(resumable(ask(status,'Continue',{inputVersion:'other'})),false)
  assert.equal(resumable(ask({...status,origin:'branch'},'Continue')),false)
  assert.equal(resumable(ask({...status,model:'other'},'Continue')),false)
  const wrongOwner=clone(status)
  wrongOwner.versions[0].owner='other'
  assert.equal(resumable(ask(wrongOwner,'Continue')),false)
  const wrongProof=clone(status)
  wrongProof.messages[1].filePlan.execution.command[2]='100'
  assert.equal(resumable(ask(wrongProof,'Continue')),false)
  const wrongTree=clone(status)
  wrongTree.versions[0].files['total.py']='def total(values): return 0'
  await assert.rejects(h.turn(ask(wrongTree,'Continue')),/project_stale/)
  const retry=await h.turn(ask(status,'Resume the project'))
  assert.equal(retry.versions.at(-1).report.ok,false)
  assert.equal(retry.versions.at(-1).parent,version.id)
  const afterRetry=await h.turn(ask(retry,'מה הסטטוס?'))
  const wrongHistory=clone(afterRetry)
  wrongHistory.versions[0].owner='other'
  assert.equal(resumable(ask(wrongHistory,'Continue')),false)
  const paused=await h.turn(ask(afterRetry,'Continue'),{stop:true})
  assert.equal(paused.messages.at(-1).state,'stopped')
  const afterPause=await h.turn(ask(paused,"What's the status?"))
  h.enableRepair()
  const n=h.calls.length
  const done=await h.turn(ask(afterPause,'Continue'))
  assert.equal(done.versions.at(-1).report.ok,true)
  assert.equal(h.runs.at(-1).exitCode,0)
  assert.equal(h.runs.at(-1).output.trim(),'39')
  assert.equal(h.calls.filter(row=>row.purpose==='project_manifest').length,1)
  assert.equal(h.calls.slice(n).some(row=>row.purpose==='project_patch'&&row.text.includes(goal)),true)
  assert.equal(h.calls.some(row=>row.purpose==='project_plan'||row.purpose==='project_edit'),false)
  assert.equal(resumable(ask(done,'Continue')),false)
})
