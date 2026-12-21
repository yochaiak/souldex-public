import {studio} from './tools'

export type AccessMode = 'ask'|'auto'|'full'
type Access = {mode:AccessMode;isolated:boolean}
export type ApprovalRequest = {
  ticket:string
  reason:'run'|'install'|'launch'
  scope:'workspace'|'registry'
  command:string[]
  resolvedCommand?:string[]
  packages?:string[]
  model?:string
}
export type ApprovalRequired = {approval:ApprovalRequest}
type PublicQuery={reason:'lookup',topic:string,provider:'research'|'photo'}
type Review = (Omit<ApprovalRequest,'ticket'>|PublicQuery) & {decide:(allow:boolean)=>void}
type Snapshot = Access & {changing:boolean;failure?:'read'|'write';review?:Review}

// Only the native process owns the grant. Nothing in the project, chat
// history, localStorage or model output can select a mode or answer a prompt.
let current:Snapshot={mode:'auto',isolated:true,changing:false}
const listeners=new Set<()=>void>()
export const permissionsSnapshot=()=>current
export function watchPermissions(listener:()=>void){
  listeners.add(listener)
  return ()=>{listeners.delete(listener)}
}
function publish(change:Partial<Snapshot>){
  current={...current,...change}
  for(const listener of listeners)listener()
}

let revision=0
export async function syncPermissions(mode?:AccessMode){
  if(current.changing || (mode && current.review))return false
  const id=++revision
  if(mode)publish({changing:true,failure:undefined})
  try{
    const result=await studio<Access>(mode?{op:'permissions',mode}:{op:'permissions'})
    if(id!==revision)return false
    if(!['auto','ask','full'].includes(result.mode)||typeof result.isolated!=='boolean')
      throw Error('permission_invalid')
    const applied=!mode||mode===result.mode
    publish({mode:result.mode,isolated:result.isolated,changing:false,failure:applied?undefined:'write'})
    return applied
  }catch{
    if(id===revision)publish({changing:false,failure:mode?'write':'read'})
    return false
  }
}

function challenge(value:unknown):value is ApprovalRequired {
  return !!value && typeof value==='object' && Object.hasOwn(value,'approval')
}

function valid(request:ApprovalRequest){
  const strings=(v:unknown)=>Array.isArray(v)&&v.every(x=>typeof x==='string')
  return typeof request?.ticket==='string' && !!request.ticket &&
    strings(request.command)&&!!request.command[0]&&
    (request.resolvedCommand===undefined||request.reason==='run'&&strings(request.resolvedCommand)&&!!request.resolvedCommand[0])&&
    (request.reason==='install'?
      request.scope==='registry'&&request.model===undefined&&
      (request.packages===undefined||strings(request.packages)):
      (request.reason==='run'||request.reason==='launch')&&request.scope==='workspace'&&
      request.packages===undefined&&(request.model===undefined||typeof request.model==='string'))
}

async function revoke(ticket?:string){
  if(typeof ticket!=='string'||!ticket)return
  // An aborted turn never sends the ticket back for execution, even if
  // the native process has already exited and cannot receive revocation.
  await studio({op:'revoke_approval',ticket}).catch(()=>{})
}

// Unannounced outbound searches need one scoped decision. This has no
// native ticket and can never be exchanged for a project command.
export async function confirmLookup(provider:PublicQuery['provider'],topic:string,signal:AbortSignal){
  try{
    await reviewOnce({reason:'lookup',provider,topic},signal)
    return true
  }catch{
    signal.throwIfAborted()
    return false
  }
}

function reviewOnce(request:ApprovalRequest|PublicQuery,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted()
    if(current.review||current.changing)throw Error('permission_busy')
    const abort=()=>decide(false)
    const expiry=setTimeout(()=>decide(false,true),900_000)
    function decide(allow:boolean,expired=false){
      // A stale click can never approve a later request.
      if(current.review?.decide!==decide)return
      clearTimeout(expiry)
      signal.removeEventListener('abort',abort)
      publish({review:undefined})
      if(signal.aborted)reject(signal.reason)
      else if(allow)resolve()
      else reject(Error(expired?'permission_invalid':'permission_denied'))
    }
    signal.addEventListener('abort',abort,{once:true})
    publish({review:request.reason==='lookup'?{...request,decide}:{command:request.command.slice(),resolvedCommand:request.resolvedCommand?.slice(),packages:request.packages?.slice(),model:request.model,
      reason:request.reason,scope:request.scope,decide}})
  })
}

// There is one foreground task and one outstanding native challenge. Don't
// allow a second action to displace a request while the user is reading it.
let inFlight=false
export async function withApproval<T>(
  operation:(ticket?:string)=>Promise<T|ApprovalRequired>, signal:AbortSignal
):Promise<T>{
  signal.throwIfAborted()
  if(inFlight||current.changing)throw Error('permission_busy')
  inFlight=true
  let ticket:string|undefined
  try{
    const first=await operation()
    if(!challenge(first)){
      signal.throwIfAborted()
      return first
    }
    const request=first.approval
    ticket=request?.ticket
    if(!valid(request))throw Error('permission_invalid')
    await reviewOnce(request,signal)
    signal.throwIfAborted()
    // Replay the original operation exactly once. Native code verifies
    // that every input matches and consumes the one-time ticket.
    const result=await operation(ticket)
    if(challenge(result)){
      if(result.approval?.ticket!==ticket)await revoke(result.approval?.ticket)
      throw Error('permission_invalid')
    }
    signal.throwIfAborted()
    return result
  }catch(error){
    await revoke(ticket)
    throw error
  }finally{
    inFlight=false
  }
}
