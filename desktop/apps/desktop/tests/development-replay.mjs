import {createHash} from 'node:crypto'
// Explicit integration checks for local development turns.
// Vite bundles the actual orchestrator. The test host dispatches Tauri
// requests to the native project workers over pipes instead of a webview.
import {build} from 'vite'
import {createInterface} from 'node:readline'
import {readFile} from 'node:fs/promises'
const c=JSON.parse(await readFile(process.env.SOULDEX_DEV_REPLAY,'utf8'))
const stagedBuild=c.op==='staged-build',stagedCheck=c.op==='verify-staged'
let lastPage
const input=createInterface({input:process.stdin})[Symbol.asyncIterator]()
let chain=Promise.resolve()
globalThis.dispatch=(op,packet)=>{
  const call=chain.then(async()=>{
    if(stagedBuild||stagedCheck){
      // The offline exercise has no installers, server, model lease or
      // executable commands. Grading cannot send any request to inference.
      const {op:action,action:tool}=packet.message??{}
      const allowed=op==='studio'&&(action==='check'||action==='runtime_end'||action==='execute'&&tool==='discover')||
        op==='browser_tool'&&['open','inspect','exercise','close'].includes(action)||
        stagedBuild&&(op==='context_state'||op==='infer'&&['models','generate','stop'].includes(action))
      if(!allowed)throw Error('Disallowed operation in static development exercise')
    }
    console.log(JSON.stringify({op,packet}))
    const {value,done}=await input.next()
    if(done)throw Error('Test host stopped')
    const row=JSON.parse(value)
    if(row.error)throw Error(row.error)
    if(stagedCheck&&op==='browser_tool'&&packet.message.op==='exercise')lastPage=row.reply?.text
    return row.reply
  })
  chain=call.catch(()=>{})
  return call
}
const built=await build({configFile:false,logLevel:'error',plugins:[{
  name:'native-test',enforce:'pre',
  resolveId(id){if(id==='@tauri-apps/api/core')return '\0rpc';if(id==='dev-replay')return '\0replay'},
  load(id){
    if(id==='\0rpc')return 'export class Channel{};export const invoke=(op,packet)=>globalThis.dispatch(op,packet)'
    if(id==='\0replay')return 'export {createProject} from "/src/chat/projectWork.ts";export {checkWorkflow} from "/src/chat/workflowCheck.ts";export {splitChecks,parseExecution} from "/src/chat/executionPlan.ts";export {runChecks} from "/src/chat/projectRun.ts";export {infer} from "/src/chat/tools.ts"'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'dev-replay',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const engine=await import('data:text/javascript;base64,'+Buffer.from(built.output[0].code).toString('base64'))
function scenarioPlan(scenario){
  const plan=engine.parseExecution({kind:'static',command:[],usesModel:false,steps:scenario.steps})
  if(!plan.steps.some(s=>s.action==='click')||!plan.steps.some(s=>s.action==='see')||
     !Array.isArray(scenario.present)||!scenario.present.length||!Array.isArray(scenario.absent)||
     [...scenario.present,...scenario.absent].some(s=>typeof s!=='string'||!s.trim()))throw Error('Invalid scenario')
  return plan
}
if(c.op==='validate-staged'){
  // Parse a private exercise without sending an IPC request.
  console.log(JSON.stringify(c.scenarios.map(item=>scenarioPlan(item).steps.length)))
  process.exit(0)
}
if(stagedCheck||['verify-recovered','verify-translation','recheck-original'].includes(c.op)){
  // An independent follow-up scenario against the exact original artifact.
  // The artifact may use its model. The orchestrator cannot edit it.
  const bytes=await readFile(c.source)
  if(createHash('sha256').update(bytes).digest('hex')!==c.sha256)throw Error('Development source changed')
  const saved=JSON.parse(bytes)
  const original=c.op==='recheck-original'
  if(saved.op!=='result'||!saved.result?.files||(!stagedCheck&&(original?saved.result.result.stage!=='program'||c.steps!==undefined:
    saved.result.result.stage!=='verified')))throw Error('Unexpected development receipt')
  const {files,plan}=saved.result
  const translator=original||c.op==='verify-translation'
  if(plan.execution.usesModel!==translator||plan.execution.kind!==(stagedCheck?'static':'server'))throw Error('Unexpected model usage')
  const executionPlan=stagedCheck?scenarioPlan(c.scenario):engine.parseExecution(original?plan.execution:{...plan.execution,steps:c.steps})
  const evidence={execution:[]},calls=[]
  const report=await engine.checkWorkflow({files,executionPlan},await engine.runChecks(files),{
    model:translator?'gemma4:12b':'',signal:new AbortController().signal,phase:x=>console.error(x),record:r=>evidence.execution.push(r),
    onInference:row=>{if(!translator)throw Error('Unexpected inference during independent check');calls.push(row)}
  })
  if(stagedCheck){
    const text=lastPage?.replace(/\s+/gu,' ').trim()
    evidence.finalText=text
    evidence.finalOK=!!text&&c.scenario.present.every(s=>text.includes(s))&&c.scenario.absent.every(s=>!text.includes(s))
  }
  const stage=report.workflow?.ok&&(!stagedCheck||report.ok&&evidence.finalOK)?'verified':'failed'
  console.log(JSON.stringify({op:'result',sourceHash:c.sha256,calls,evidence,
    result:{plan:{execution:executionPlan},result:{stage,report,issue:report.workflow?.issue}}}))
  process.exitCode=stage==='verified'?0:1
}else{
if(stagedBuild){
  if(typeof c.prompt!=='string'||!c.prompt.trim()||c.model!=='gemma4:12b'||c.policy!=='auto')throw Error('Invalid staged development request')
  c.messages=[{role:'user',content:c.prompt}]
}else if(c.op==='translation'){
  c.model='gemma4:12b'
  c.policy='auto'
  c.messages=[{role:'user',content:'Build and run a small Python web app for translating French words into English using the locally installed model. I want to type a word, press Translate and see just its English translation. Check it in the browser.'}]
}else{
  const last=c.messages.pop()
  if(c.messages.length!==3||c.messages[2].content!=='Continue'||c.messages[1].state!=='stopped'||
    last.state!=='stopped'||c.versions.length||c.messages[1].filePlan?.execution?.usesModel!==false||
    c.messages[1].draftFiles==null)throw Error('Only a stopped development replay is supported')
}
const calls=[],signal=new AbortController().signal
const evidence={}
const w={signal,ui:en=>en,phase:label=>console.error(label),onInference:row=>calls.push(row),
  diagnostic:issue=>console.error(issue.slice(0,180)),evidence:row=>Object.assign(evidence,row),
  call:async(purpose,messages)=>{
    const began=performance.now()
    let response,completed=false
    try{
      response=await engine.infer(c.model,purpose,messages,signal,undefined,value=>{response=value})
      completed=true
      if(response.truncated)throw Error('context_limit')
      return response.text
    }finally{
      const {inputTokens,outputTokens,truncated,elapsedMs,firstMs}=response??{}
      calls.push({purpose,inputTokens,outputTokens,elapsedMs,truncated,firstMs,
        status:completed?'done':'failed',wallMs:Math.round(performance.now()-began)})
    }
  }}
let result
try{
  result=await engine.createProject(c,[{role:'user',content:c.messages.at(-1).content}],w,engine.runChecks,()=>{})
}catch(error){
  if(!stagedBuild)throw error
  result={result:{stage:'failed',issue:String(error?.message??error).slice(0,280)}}
}
console.log(JSON.stringify({op:'result',result,calls,evidence}))
}
