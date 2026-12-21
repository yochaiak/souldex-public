import type { Copy } from './copy'
import type { PressureMemory } from './engine'

type Props={
  memory:PressureMemory
  t:Copy
  bytes:(value:number)=>string
  time:(ms:number)=>string
}

export function CallMemory({memory:m,t,bytes,time}:Props){
  const l=t.calls.memory
  const delta=(value:number)=>{
    const magnitude=bytes(Math.abs(value))
    const direction=value>0?l.up:value<0?l.down:l.same
    return <dd>
      <span className="deltaDirection">{direction} </span>
      <bdi dir="ltr"><span aria-hidden>{value>0?'+':value<0?'−':''}</span>{magnitude}</bdi>
    </dd>
  }
  return <div className="callMemory" role="group" aria-label={l.title}>
    <h5>{l.title}</h5>
    <p>{l.scope}</p>
    <div role="group" aria-label={l.stop}>
      <h6>{l.stop}</h6>
      <dl>
        <dt>{l.toStop}</dt><dd><bdi dir="ltr">{time(m.to_stop_ms)}</bdi></dd>
        <dt>{l.wired}</dt>{delta(m.wired_at_stop)}
        <dt>{l.compressed}</dt>{delta(m.compressed_at_stop)}
      </dl>
    </div>
    <div role="group" aria-label={l.after}>
      <h6>{l.after}</h6>
      <dl>
        <dt>{l.cleanup}</dt><dd><bdi dir="ltr">{time(m.cleanup_ms)}</bdi></dd>
        <dt>{l.wired}</dt>{delta(m.wired_after)}
        <dt>{l.compressed}</dt>{delta(m.compressed_after)}
      </dl>
    </div>
  </div>
}
