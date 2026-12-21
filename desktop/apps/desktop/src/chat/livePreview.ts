import {launchOptions} from './execution'
import {parseExecution} from './executionPlan'
import type {Version} from './kinds'
import {withApproval,type ApprovalRequired} from './permissions'
import {browserTool,digest,modelLease,studio,uid,verifyFiles,type Frame} from './tools'

export type PreviewAction={op:'click';x:number;y:number}|{op:'scroll';dx:number;dy:number}|
  {op:'key';key:string}|{op:'text';text:string}|{op:'snapshot'}|{op:'inspect'}
export type PreviewPhase='verify'|'install'|'model'|'launch'|'open'
type PreviewOptions={
  version:Version;owner:string;model:string;width:number;height:number
  phase:(phase:PreviewPhase)=>void
}
type Session={
  ready:Promise<Frame>
  send:(action:PreviewAction)=>Promise<Frame>
  close:()=>Promise<void>
}

// The native desktop has one browser. Keep the old owner registered until
// all outstanding IPC and cleanup have settled, including a late lease.
let current:Session|undefined
export function stopLivePreview(){
  return current?.close()??Promise.resolve()
}

export function startPreview({version,owner,model,width,height,phase}:PreviewOptions):Session{
  const previous=stopLivePreview()
  const abort=new AbortController()
  const {signal}=abort
  const id=uid()
  const server=version.executionPlan?.kind==='server'
  let closing:Promise<void>|undefined
  let opened=false,leased=false,staged=false,executing=false

  async function execute(action:'install'|'launch',command:string[],files:Version['files']){
    signal.throwIfAborted()
    phase(action)
    const packet={op:'execute',action,id,files,command,...(action==='launch'?launchOptions(command):{})}
    staged=true
    executing=true
    try{
      const result=await withApproval<{ok:boolean}>(ticket=>studio<{ok:boolean}|ApprovalRequired>(
        ticket?{...packet,ticket}:packet),signal)
      if(result.ok!==true)throw Error('preview_'+action)
    }finally{executing=false}
  }
  async function open(){
    signal.throwIfAborted()
    if(server){
      phase('verify')
      const plan=parseExecution(version.executionPlan)
      const command=plan.command.slice()
      const saved={...version,files:{...version.files}}
      if(!saved.project||!saved.hash)throw Error('project_stale')
      const [hash,verified]=await Promise.all([digest(saved.files),verifyFiles(saved,owner)])
      signal.throwIfAborted()
      if(hash!==saved.hash||!verified)throw Error('project_stale')
      if(saved.files['requirements.txt']?.replace(/#.*$/gm,'').trim())
        await execute('install',[],saved.files)
      if(plan.usesModel){
        signal.throwIfAborted()
        phase('model')
        if(!model)throw Error('preview_model')
        await modelLease(id,model)
        leased=true
      }
      await execute('launch',command,saved.files)
    }
    signal.throwIfAborted()
    phase('open')
    opened=true
    // The native worker resolves the session's own listener. Never hand it
    // a model-selected URL. Do not replay the agent's test steps here.
    const frame=await browserTool(server?{op:'open_service',session:id}:
      {op:'open',files:version.files,width,height})
    signal.throwIfAborted()
    return frame
  }
  async function input(action:PreviewAction){
    signal.throwIfAborted()
    if(server){
      if(action.op==='inspect')throw Error('preview_action')
      const state=await studio<{ok:boolean}>({op:'runtime_alive',id})
      signal.throwIfAborted()
      if(state.ok!==true)throw Error('runtime_exited')
    }
    const frame=await browserTool(action)
    signal.throwIfAborted()
    return frame
  }
  const ready=previous.then(open)
  let tail=ready
  function send(action:PreviewAction){
    if(signal.aborted)return Promise.reject(signal.reason)
    tail=tail.then(()=>input(action))
    return tail
  }
  function end(){return studio({op:'runtime_end',id}).catch(()=>{})}
  function close(){
    if(closing)return closing
    abort.abort()
    // Interrupt installation or launch promptly. Repeat the scoped end
    // after the reply in case a pending spawn crossed the cancellation.
    const cancel=executing?end():undefined
    closing=Promise.allSettled([tail,cancel]).then(async()=>{
      if(opened)await browserTool({op:'close'}).catch(()=>{})
      if(staged)await end()
      if(leased)await modelLease(id).catch(()=>{})
      if(current===session)current=undefined
    })
    return closing
  }
  const session={ready,send,close}
  current=session
  return session
}
