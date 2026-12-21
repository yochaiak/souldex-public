import { Check, CircleAlert, Cpu, ShieldCheck } from 'lucide-react'
import type { Copy } from './copy'
import type { Runtime } from './engine'

type Props={
  t:Copy
  runtime?:Runtime
  noModel:boolean
  demo:boolean
  choose:(withoutModel:boolean)=>void
  attach:()=>void
}

export function ModePicker({t,runtime,noModel,demo,choose,attach}:Props){
  return <div className="modePicker">
    <p>{t.modeScope}</p>
    <div role="group" aria-label={t.taskMode}>
      <button type="button" aria-label={t.model} aria-pressed={!noModel}
        aria-describedby="withModel" onClick={()=>choose(false)}>
        <Cpu size={18} aria-hidden/>
        <span>
          <strong>{t.model}</strong>
          {runtime?.available&&<bdi dir="ltr">{runtime.model}</bdi>}
          <small id="withModel">{t.modelPlan}</small>
        </span>
        {!noModel&&<Check size={18} aria-hidden/>}
      </button>
      <button type="button" aria-label={t.noInference} aria-pressed={noModel}
        aria-describedby="withoutModel" disabled={demo} onClick={()=>choose(true)}>
        <ShieldCheck size={18} aria-hidden/>
        <span>
          <strong>{t.noInference}</strong>
          <small id="withoutModel">{t.noModelPlan} {t.noModelScope}</small>
        </span>
        {noModel&&<Check size={18} aria-hidden/>}
      </button>
    </div>
    {demo ? <>
      <p>{t.demoMode}</p>
      <button className="textLink" onClick={attach}>{t.pickFiles}</button>
    </> : runtime?.available===false && <p role="status" className="manifestNotice">
      <CircleAlert size={16} aria-hidden/>{t.modelMissing}
    </p>}
  </div>
}
