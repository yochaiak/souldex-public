import { GitCompare } from 'lucide-react'
import type { Comparison, Locale } from './engine'
import { ComparisonRow, comparisonLabels } from './ComparisonRow'

type Props={
  locale:Locale
  status:'idle'|'loading'|'error'|'ready'
  comparison?:Comparison
  onOpen:()=>void
  disabled:boolean
}

export function RecallComparison({locale,status,comparison,onOpen,disabled}:Props){
  const l=comparisonLabels[locale]
  if(status!=='ready'||!comparison){
    const loading=status==='loading'
    return <div className="recallComparison">
      <button type="button" className="outline" disabled={disabled||loading} onClick={onOpen}>
        <GitCompare size={16} aria-hidden/>{l.open}
      </button>
      {loading&&<p role="status">{l.loading}</p>}
      {(status==='error'||status==='ready')&&<p role="alert">{l.error}</p>}
    </div>
  }
  return <div className="recallComparison" role="group" aria-label={l.title} key={comparison.ticket}>
    <h4>{l.title}</h4>
    <InputRows locale={locale} comparison={comparison}/>
  </div>
}

export function InputRows({locale,comparison}:{
  locale:Locale;comparison:Pick<Comparison,'previous_goal'|'current_goal'|'files'>
}){
  const l=comparisonLabels[locale]
  const {previous_goal:before,current_goal:now,files}=comparison
  return <>
    {before!==undefined&&now!==undefined&&before!==now&&
      <ComparisonRow name={l.goal} previous={before} current={now} goal l={l}/>}
    {files.map(({name,role,changed,previous,current})=>changed?
      previous!==undefined&&current!==undefined
        ? <ComparisonRow key={name} name={name} role={l.roles[role]} previous={previous} current={current} l={l}/>
        : <p key={name} role="alert">{l.error}</p>
      : <div className="comparisonRow" key={name}>
          <span><small>{l.roles[role]}</small><bdi dir="ltr">{name}</bdi></span>
          <strong>{l.same}</strong>
        </div>)}
  </>
}
