import type {Conversation,Files,Message} from './kinds'
import {isContinuation} from './taskContinuity'

export type PackageRunState={owner:string,request:string,author:string,version:string,hash:string,
  command:string[],phase:'pending'|'failed'|'complete'}
export type BuildArtifact={path:string,bytes:number,sha256:string}
export type PackageScriptEvidence={name:string,command:string[],kind:'test'|'build'|'command',artifacts?:BuildArtifact[]}

export function authoredPackageCommand(text:string){
  if(/[\r\n\p{C}]/u.test(text))return
  const command=text.trim().replace(/^(?:(?:please )?(?:run|execute) |(?:בבקשה )?(?:הרץ|תריץ|הפעל) )/iu,'')
    .replace(/[.!]$/u,'').trim().replace(/^`([^`]+)`$/u,'$1')
  const match=/^npm (test|run ([a-zA-Z0-9_:-]{1,64}))$/u.exec(command)
  if(match)return command.split(' ')
}

export function packageCommand(c:Conversation|undefined,q:Message|undefined=c?.messages.at(-1)){
  if(!c||!q||q.role!=='user'||q.mode==='chat'||q.mode==='build'||q.attachments?.length||q.datasets?.length||c.datasets?.length||q.undo||c.writingId||
    q.inputVersion!==c.selected||q.inputWriting!==undefined)return
  const matches=c.versions.filter(v=>v.id===c.selected)
  if(matches.length!==1)return
  const base=matches[0]
  if(!base?.hash||base.owner!==c.id||!base.project)return
  const command=authoredPackageCommand(q.content)
  if(command)return {command,author:q.id,base}
  if(!isContinuation(q.content))return
  // A repeated Continue may only address a contiguous chain of attempts
  // on the same exact version. New approval is obtained on every run.
  const end=c.messages.at(-1)===q?c.messages.length-1:c.messages.length
  let author='',savedCommand:string[]|undefined
  for(let i=end-1;i>0;i-=2){
    const m=c.messages[i],previous=c.messages[i-1],state=m?.packageRun
    if(m?.role!=='assistant'||previous?.role!=='user'||!state||!['stopped','error','done'].includes(m.state??'')||
      !['pending','failed'].includes(state.phase)||m.version||m.writing||m.undo||m.taskStatusOf||
      state.owner!==c.id||state.version!==base.id||state.hash!==base.hash||state.request!==previous.id||
      previous.inputVersion!==base.id||previous.attachments?.length||previous.datasets?.length||previous.undo||
      previous.mode==='chat'||previous.mode==='build'||previous.inputWriting!==undefined)return
    if(!author){author=state.author;savedCommand=state.command}
    if(author!==state.author||JSON.stringify(savedCommand)!==JSON.stringify(state.command))return
    if(previous.id===author){
      const exact=authoredPackageCommand(previous.content)
      if(exact&&JSON.stringify(exact)===JSON.stringify(savedCommand))return {command:exact,author,base}
      return
    }
    if(!isContinuation(previous.content))return
  }
}

export function readPackageEvidence(raw:unknown,command:string[],files:Files):PackageScriptEvidence|undefined{
  if(!raw||typeof raw!=='object')return
  const {name,command:resolved,kind,artifacts}=raw as Partial<PackageScriptEvidence>
  const expected=command[1]==='test'?'test':command[2]
  if(name!==expected||!Array.isArray(resolved)||!['node','tsc'].includes(resolved[0])||resolved.length>32||
    !resolved.every(arg=>typeof arg==='string'&&arg.length<=500)||!['test','build','command'].includes(kind??''))return
  let script:unknown
  try{script=JSON.parse(files['package.json'])?.scripts?.[expected]}catch{return}
  if(typeof script!=='string'||JSON.stringify(script.trim().split(/\s+/u))!==JSON.stringify(resolved))return
  if(resolved[0]==='tsc'){
    const config=resolved.length===1?'tsconfig.json':resolved.length===3&&['-p','--project'].includes(resolved[1])?
      resolved[2].replace(/^\.\//u,''):undefined
    if(name!=='build'||!config?.endsWith('.json')||!Object.hasOwn(files,config))return
  }
  const entry=resolved[1]==='--experimental-transform-types'?resolved[2]:resolved[1]
  const actual=entry==='--test'?'test':name==='build'?'build':'command'
  if(actual!==kind)return
  if(artifacts!==undefined){
    if(kind!=='build'||!Array.isArray(artifacts)||!artifacts.length||artifacts.length>128)return
    const paths=new Set<string>()
    let total=0
    for(const artifact of artifacts){
      if(!artifact||typeof artifact.path!=='string'||artifact.path.length>512||
        !/^(?:dist|build)(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$/u.test(artifact.path)||paths.has(artifact.path)||
        !Number.isSafeInteger(artifact.bytes)||artifact.bytes<0||!/^[0-9a-f]{64}$/u.test(artifact.sha256))return
      paths.add(artifact.path)
      total+=artifact.bytes
    }
    if(total===0||total>64*1024*1024)return
  }
  return {name,command:resolved,kind:actual,...(artifacts?{artifacts}:{})}
}
