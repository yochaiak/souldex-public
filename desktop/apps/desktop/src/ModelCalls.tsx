import { ChevronDown } from 'lucide-react'
import type { Copy } from './copy'
import type { CallTrace, ModelCall, Task } from './engine'
import { CallMemory } from './CallMemory'
import './modelCalls.css'

const number = new Intl.NumberFormat('en-US', {maximumFractionDigits:3})
const time = (ms:number) => ms<1000 ? number.format(ms)+' ms' : number.format(ms/1000)+' s'
function bytes(value:number) {
  const power = value>=2**30 ? 3 : value>=2**20 ? 2 : value>=1024 ? 1 : 0
  return number.format(value/1024**power)+' '+['B','KiB','MiB','GiB'][power]
}

function Metric({label,value}:{label:string,value:string}) {
  return <><dt>{label}</dt><dd dir="ltr">{value}</dd></>
}

function Measurements({call:c,t}:{call:ModelCall,t:Copy}) {
  const l=t.calls
  const chat=[c.first_ms,c.prefill_ms,c.decode_ms].some(value=>value!==undefined)
  const measured=chat||c.cold_ms!==undefined||c.wall_ms!==undefined
  const process=c.model_cpu_ms!==undefined||c.model_peak_bytes!==undefined
  const allocations=c.runtime_bytes!==undefined||c.accelerator_bytes!==undefined
  return <>
    {measured&&<div>
      <h5>{l.timing}</h5>
      <dl>
        {c.cold_ms!==undefined&&<Metric label={l.preload} value={time(c.cold_ms)}/>}
        {c.wall_ms!==undefined&&<Metric label={l.chat} value={time(c.wall_ms)}/>}
      </dl>
      {chat&&<dl className={c.wall_ms!==undefined?'chatMetrics':undefined}>
        {c.first_ms!==undefined&&<Metric label={l.first} value={time(c.first_ms)}/>}
        {c.prefill_ms!==undefined&&<Metric label={l.prefill} value={time(c.prefill_ms)}/>}
        {c.decode_ms!==undefined&&<Metric label={l.decode} value={time(c.decode_ms)}/>}
      </dl>}
      {c.first_ms!==undefined&&<p>{l.firstNote}</p>}
    </div>}
    {c.input!==undefined&&c.output!==undefined&&<div>
      <h5>{l.used}</h5>
      <dl>
        <Metric label={t.input} value={number.format(c.input)+' / '+number.format(c.limit)}/>
        <Metric label={t.output} value={number.format(c.output)+' / '+number.format(c.out_limit)}/>
      </dl>
    </div>}
    {process&&<div>
      <h5>{l.process}</h5>
      <dl>
        {c.model_cpu_ms!==undefined&&<Metric label={t.cpu} value={time(c.model_cpu_ms)}/>}
        {c.model_peak_bytes!==undefined&&<Metric label={t.memory} value={bytes(c.model_peak_bytes)}/>}
      </dl>
    </div>}
    {allocations&&<div>
      <h5>{l.allocations}</h5>
      <dl>
        {c.runtime_bytes!==undefined&&<Metric label={l.runtime} value={bytes(c.runtime_bytes)}/>}
        {c.accelerator_bytes!==undefined&&<Metric label={l.accelerator} value={bytes(c.accelerator_bytes)}/>}
      </dl>
      <p>{l.overlap}</p>
    </div>}
  </>
}

function Interruption({trace,t}:{trace:CallTrace,t:Copy}){
  const l=t.calls.trace
  const {phase,before,after,guard,samples}=trace
  return <div className="callTrace" role="group" aria-label={l.title}>
    <h5>{l.title}</h5>
    <dl>
      <dt>{l.phase}</dt><dd>{l.phases[phase]}</dd>
      <dt>{l.before}</dt><dd>{l.readings[before]}</dd>
      <dt>{l.guard}</dt><dd className={guard==='none'?undefined:'guardStop'}>
        {guard==='none'?l.none:l.readings[guard]}
      </dd>
      <dt>{l.after}</dt><dd>{l.readings[after]}</dd>
      <dt>{l.samples}</dt><dd><bdi dir="ltr">{number.format(samples)}</bdi></dd>
    </dl>
    <p>{phase==='preflight'?l.preflight:l.later}</p>
  </div>
}

function Incomplete({call:c,t}:{call:ModelCall,t:Copy}) {
  const l=t.calls
  const refused=c.finish==='refused'
  return <div>
    <h5>{l.limits}</h5>
    <dl>
      <Metric label={t.input} value={number.format(c.limit)}/>
      <Metric label={t.output} value={number.format(c.out_limit)}/>
      {refused&&c.required!==undefined&&<>
        <Metric label={l.required} value={number.format(c.required)}/>
        <Metric label={l.over} value={number.format(c.required-c.limit)}/>
      </>}
    </dl>
    <p className="callNotice">{refused?l.refused:c.trace?l.trace.unverified:l.interrupted}</p>
  </div>
}

export function ModelCalls({task,t}:{task:Task,t:Copy}) {
  if(!task.model_calls?.length||task.summary||task.state==='cancelled'||task.no_model||task.manual||task.attempt<1)return null
  const l=t.calls
  return <div className="modelCalls" role="group" aria-label={l.title}>
    <h4>{l.title}</h4>
    {task.model_calls.map((call,i)=>
      <details key={task.id+':'+task.attempt+':'+i}>
        <summary>
          <span className="callLabel">
            <strong>{l.call} {i+1}{i>0&&' · '+l.retry}</strong>
            <span className="callFinish" data-finish={call.finish}>{l.finish[call.finish]}</span>
          </span>
          <span dir="ltr" className="callElapsed" title={t.elapsed}>{time(call.elapsed_ms)}</span>
          <ChevronDown size={15} aria-hidden/>
        </summary>
        <div className="callMetrics">
          {call.finish==='interrupted'&&task.usage_pending==='model'&&call.trace&&<>
            <Interruption trace={call.trace} t={t}/>
            {call.memory&&<CallMemory memory={call.memory} t={t} bytes={bytes} time={time}/>}
          </>}
          {call.finish==='refused'||call.finish==='interrupted'
            ? <Incomplete call={call} t={t}/>
            : <Measurements call={call} t={t}/>}
        </div>
      </details>
    )}
  </div>
}
