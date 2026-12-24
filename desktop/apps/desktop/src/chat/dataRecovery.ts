import {studio,type Purpose} from './tools'
import type {Turn} from './pantheon'
import {dataJob} from './dataBridge'
import type {DatasetRef,DataReceipt,DataProgress} from './dataTypes'
import type {Locale} from './kinds'

type Pressure='normal'|'warning'|'critical'|'unknown'
type Kind='worker'|'model'
type Call=(purpose:Purpose,prompt:Turn[],recovery?:boolean)=>Promise<string>
type Controls={pressure:()=>Promise<Pressure>,sleep:(ms:number,signal:AbortSignal)=>Promise<void>,now:()=>number}
const maxWait=60000

function sleep(ms:number,signal:AbortSignal){
  signal.throwIfAborted()
  return new Promise<void>((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(signal.reason)}
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve()},ms)
    signal.addEventListener('abort',stop,{once:true})
  })
}

// The native read is just a sysctl. Do not run model/tool discovery, open
// sources or reserve the shared compute slot while macOS is under pressure.
const controls:Controls={
  now:()=>performance.now(),sleep,
  pressure:async()=>(await studio<{memoryPressure:Pressure}>({op:'data_pressure'})).memoryPressure
}

export async function checkGrants(owner:string,refs:DatasetRef[],signal:AbortSignal,update:(p:DataProgress)=>void){
  const current=await dataJob<DatasetRef[]>(owner,{op:'list',sources:refs.map(r=>r.id),versions:refs.map(r=>r.version)},signal,update)
  if(!Array.isArray(current)||current.length!==refs.length||current.some((g,i)=>
    g.id!==refs[i].id||g.version!==refs[i].version||!!g.live!==!!refs[i].live))throw Error('data_changed')
}

// One retry budget belongs to one user request, across inspection, planning,
// execution and review. Re-enter only the failed read, retaining all accepted
// steps in the caller. Never silently start another live database snapshot.
export class DataRecovery {
  private readonly stats={retries:0,waitedMs:0,worker:0,model:0}
  private readonly refs:DatasetRef[]
  constructor(private owner:string,refs:DatasetRef[],private signal:AbortSignal,
    private phase:(s:string)=>void,private locale:Locale,private clock:Controls=controls){
    this.refs=refs.map(r=>({...r}))
  }

  private async probe(){
    const signal=this.signal
    signal.throwIfAborted()
    const timer=new AbortController()
    const cancel=()=>timer.abort(signal.reason)
    signal.addEventListener('abort',cancel,{once:true})
    try{
      return await Promise.race([this.clock.pressure(),sleep(2000,timer.signal).then(()=>'unknown' as const)])
    }catch{
      signal.throwIfAborted()
      return 'unknown' as const
    }finally{
      timer.abort()
      signal.removeEventListener('abort',cancel)
    }
  }

  private async ready(kind:Kind,attempt:number){
    const {signal,clock,stats}=this
    const start=clock.now()
    const remaining=()=>maxWait-stats.waitedMs-(clock.now()-start)
    const he=this.locale==='he'
    // Require a stable reading after a failed allocation. Never load a
    // model while macOS is still warning. The worker has native warning
    // limits and can retry after a sustained warning with one thread.
    let stable=0,delay=attempt?3000:1000
    try{
      while(remaining()>0){
        signal.throwIfAborted()
        const pressure=await this.probe()
        if(!['critical','warning','normal'].includes(pressure))return false
        stable=pressure==='normal'||kind==='worker'&&pressure==='warning'?stable+1:0
        if(remaining()<=0)return false
        if(stable>=2)return true
        const seconds=Math.ceil(remaining()/1000)
        this.phase(he?'ממתין לשחרור זיכרון · ניסיון חוזר אוטומטי תוך עד '+seconds+' שניות':
          'Waiting for memory · Automatic retry window '+seconds+' s')
        await clock.sleep(Math.min(remaining(),delay),signal)
        delay=Math.min(4000,delay*2)
      }
      return false
    }finally{
      stats.waitedMs+=Math.round(clock.now()-start)
    }
  }

  private async run<T>(kind:Kind,operation:(reduced:boolean)=>Promise<T>):Promise<T>{
    for(let attempt=0;;attempt++){
      this.signal.throwIfAborted()
      try{
        const answer=await operation(this.stats.retries>0)
        this.signal.throwIfAborted()
        return answer
      }catch(e){
        this.signal.throwIfAborted()
        const code=e instanceof Error?e.message:String(e)
        if(code!==(kind==='worker'?'data_memory':'data_model_pressure')||
          attempt>=2||this.stats.retries>=4||this.refs.some(r=>r.live)||!await this.ready(kind,attempt))throw e
        this.phase(this.locale==='he'?'אימות מחדש של המקורות':'Rechecking sources before retry')
        await checkGrants(this.owner,this.refs,this.signal,()=>{})
        this.signal.throwIfAborted()
        this.stats[kind]++
        this.stats.retries++
        this.phase(this.locale==='he'?'ממשיך עם פחות זיכרון':'Resuming with reduced memory use')
      }
    }
  }

  job:typeof dataJob=<T>(owner:string,request:object,signal:AbortSignal,update:(p:DataProgress)=>void)=>{
    if(owner!==this.owner||signal!==this.signal||!('op' in request)||
      request.op!=='query'&&request.op!=='inspect'&&request.op!=='rules')throw Error('data_invalid')
    return this.run('worker',reduced=>dataJob<T>(owner,reduced?{...request,threads:1,batch:8192}:request,signal,update))
  }

  model(call:Call){
    return (purpose:Purpose,prompt:Turn[])=>this.run('model',reduced=>call(purpose,prompt,reduced))
  }

  record(d:DataReceipt){
    if(!this.stats.retries&&!this.stats.waitedMs)return
    d.recovery={...this.stats}
    d.fallback=true
  }
}
