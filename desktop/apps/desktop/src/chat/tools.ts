import { Channel, invoke } from '@tauri-apps/api/core'
import type { CallUsage, Files, Locale, Version } from './kinds'
import type { Turn } from './pantheon'
import { stuckAnswer } from './repeats'
import { asksRepetition } from './requestWords'

export const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')
export type StepTrace={action:string,target:string,ok:boolean,expectedText?:string,startedAt?:number,observedAt?:number,lastReplyAt?:number,missed?:{begin:number,end:number}}
export type Frame={id:string,ok:boolean,image:string,width:number,height:number,title:string,text:string,controls:string[],
  assertions?:number,trace?:StepTrace[],
  scriptAssets?:{path:string,loaded:boolean}[],styleAssets?:{path:string,loaded:boolean}[],
  blank:boolean, textEntry?:boolean, errors:string[], styleLoaded:boolean, scriptLoaded:boolean, inspection?:{clicked:string,changed:boolean,form?:import('./artifacts').FormReceipt}}
export async function browserTool(request:Record<string,unknown>):Promise<Frame>{
  const frame=await invoke<Frame>('browser_tool',{message:{...request,id:uid()}})
  if(!frame?.ok) throw Error('preview_failed')
  return frame
}
export type Result={localOnly?:boolean,type:string,text:string,models?:string[],default?:string,error?:string,inputTokens:number,outputTokens:number,truncated:boolean,
  firstMs?:number|null,elapsedMs?:number|null,repeated?:boolean}
function model(message:object, receive:(text:string)=>void=()=>{}){
  const events=new Channel<string>()
  events.onmessage=receive
  return invoke<Result>('infer',{message,events})
}
export async function modelLease(id:string,name?:string):Promise<CallUsage[]>{
  const channel=new Channel<string>()
  channel.onmessage=()=>{}
  const r=await invoke<{type:string,calls?:CallUsage[]}>('infer',{message:name?
    {op:'lend',id,model:name}:{op:'release',id},events:channel})
  if(r.type!==(name?'leased':'released'))throw Error('runtime_inference')
  return (r.calls??[]).map(row=>({...row,purpose:'application'}))
}
// The second value for `checked` is the model for someone who never chose one.
// It is empty if the only installed model needs more memory than this Mac has.
export async function models(policy?:(locked:boolean)=>void,checked?:(known:boolean,first:string)=>void,locale:Locale='en'){
  const result=await model({id:uid(),op:'models',locale})
  policy?.(result.localOnly===true)
  checked?.(!result.error&&Array.isArray(result.models),result.default??result.models?.[0]??'')
  return result.models??[]
}
export type Purpose='data_terms'|'data_plan'|'data_step'|'data_conclude'|'data_select'|'data_review'|'public_terms'|'library_terms'|'library_answer'|'orchestrate'|'illustration'|'chat'|'writing'|'route'|'build'|'repair'|'style'|'logic'|'project_plan'|'project_probe'|'project_edit'|'project_roadmap'|'project_manifest'|'project_blueprint'|'project_file'|'project_dependencies'|'project_patch'|'project_css'|'project_extend'|'project_replan'|'application'
// A small local model can repeat one sentence until it reaches its limit. The
// rest of such a text is worthless and takes up to a minute. If the end only
// repeats itself, this returns the text up to its last complete sentence.
export function beforeRepetition(text:string){
  const tail=text.slice(-1200),border=[0]
  if(tail.length<1200)return
  for(let i=1,k=0;i<tail.length;i++){
    while(k&&tail[i]!==tail[k])k=border[k-1]
    if(tail[i]===tail[k])k++
    border.push(k)
  }
  const period=tail.length-border.at(-1)!
  if(period>240||!/\p{L}{2}/u.test(tail.slice(0,period)))return
  let start=text.length-period
  while(start&&text[start-1]===text[start-1+period])start--
  const once=text.slice(0,start+period)
  return (once.match(/^[\s\S]*(?:[.!?…](?=\s|$)|\n)/u)?.[0]??once).trimEnd()
    // A heading or a list number without its text is no ending.
    .replace(/(?:\n\s*(?:#{1,6} [^\n]*|[-*_]{3,}|\d+[.)]|[-*]))+$/u,'').trim()
}
export class RepeatedText extends Error{
  text:string
  constructor(text:string){super('context_limit');this.text=text}
}
export async function infer(name:string,purpose:Purpose,messages:Turn[],signal:AbortSignal,delta?:(text:string)=>void,
  onResult?:(value:Result)=>void,chatBudget?:'compact'|'recover',dataRecovery=false,again=false):Promise<Result&{text:string}>{
  signal.throwIfAborted()
  const id=uid()
  const cancel=()=>void model({op:'stop',id}).catch(()=>{})
  signal.addEventListener('abort',cancel,{once:true})
  let finished=false
  try{
    const hint=dataRecovery&&purpose.startsWith('data_')?{dataRecovery:true}:purpose==='chat'&&chatBudget?{chatBudget}:{}
    const watched=(purpose==='chat'||purpose==='writing')&&!asksRepetition(messages.at(-1)?.content.slice(-2000)??'')
    let text='',seen=0,sound:string|undefined
    let shown=false
    let value=await model({id,op:'generate',model:name,purpose,messages,...hint,...(again?{retry:true}:{})},s=>{
      if(signal.aborted||finished||sound!==undefined)return
      shown=true
      delta?.(s)
      if(!watched)return
      text+=s
      if(text.length-seen<(purpose==='chat'?80:200))return
      seen=text.length
      sound=(purpose==='chat'?stuckAnswer(text,messages):undefined)??beforeRepetition(text)
      if(sound!==undefined)cancel()
    })
    if(sound!==undefined)value={...value,type:'done',text:sound,truncated:true,repeated:true}
    // Preserve returned counters even if a stop arrived during the request.
    onResult?.(value)
    signal.throwIfAborted()
    // Half a character at one place must not cost the whole answer. What the
    // first try showed is replaced when the second one is complete.
    if(value.type!=='done'&&value.error==='broken_model_output'&&!again&&(purpose==='chat'||purpose==='writing'))
      return await infer(name,purpose,messages,signal,shown?undefined:delta,onResult,chatBudget,dataRecovery,true)
    if(value.type!=='done') throw Error(value.error||'inference_failed')
    // An answer of nothing but copies is empty too. The chat then tries once more.
    if(!value.text.trim()&&!(value.repeated&&purpose==='chat')) throw Error('empty_model_output')
    return value
  } finally {
    finished=true
    signal.removeEventListener('abort',cancel)
  }
}
export const studio=<T>(message:object)=>invoke<T>('studio',{message})
export const verifyFiles=async (version:Version,owner:string)=>
  (await studio<{matches:boolean}>({op:'verify',id:version.owner??owner,version:version.id,files:version.files})).matches
export async function digest(files:Files){
  const source=JSON.stringify(Object.keys(files).sort().map(key=>[key,files[key]]))
  if(!crypto.subtle) return studio<string>({op:'digest',source})
  const bytes=new TextEncoder().encode(source)
  const hash=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}
