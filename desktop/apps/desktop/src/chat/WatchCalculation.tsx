import {mean} from './dataExact'
import {exactDifference} from './dataCompare'
import type {Locale} from './kinds'
import type {Measure,Recheck} from './dataRecheck'

type Cell={value:string|null,present:string,missing:string}
export type Calculation={total:string,matched:string,results:Cell[]}

function label(m:Measure,he:boolean){
  const labels:Record<string,string>=he?
    {sum:'סכום',min:'מינימום',max:'מקסימום',avg:'ממוצע',count:m.column?'ערכים קיימים':'מספר שורות',missing:'ערכים חסרים',distinct:'ערכים שונים'}:
    {sum:'Sum',min:'Minimum',max:'Maximum',avg:'Average',count:m.column?'Non-null values':'Row count',missing:'Missing values',distinct:'Distinct values'}
  return <>{labels[m.op]}{m.column&&<> · <bdi>{m.column}</bdi></>}</>
}

export function WatchScope({spec,locale}:{spec:Recheck,locale:Locale}){
  const he=locale==='he'
  const ops:Record<string,string>=he?{is_null:'חסר',not_null:'קיים',contains:'מכיל'}:
    {is_null:'is null',not_null:'is present',contains:'contains'}
  return <div className="sdWatchScope">
    {spec.metrics.map((m,i)=><div key={i}>{label(m,he)}</div>)}
    {!spec.filters.length?<small>{he?'כל השורות':'All rows'}</small>:<>
      <small>{he?'כל התנאים חייבים להתקיים':'All conditions must match'}</small>
      {spec.filters.map((f,i)=><div key={i} dir="ltr"><bdi>{f.column}</bdi> {ops[f.op]??f.op}
        {f.op!=='is_null'&&f.op!=='not_null'&&<> <bdi>{JSON.stringify(f.value)}</bdi></>}</div>)}
    </>}
    {spec.header&&<small>{he?'הרשומה הראשונה משמשת לכותרות.':'The first record supplies column headers.'}</small>}
  </div>
}

function amount(op:string,cell:Cell,total:string){
  return op==='avg'?mean(cell.value,cell.present,BigInt(total)):cell.value
}

export function WatchCalculation({locale,spec,now,prior}:{locale:Locale,spec:Recheck,now:Calculation,prior?:Calculation}){
  const he=locale==='he'
  const t=(en:string,iw:string)=>he?iw:en
  if(now.results.length!==spec.metrics.length||prior&&prior.results.length!==spec.metrics.length)return null
  return <>
    <div className="sdWatchRows">
      {t('Matching rows','שורות תואמות')} · <bdi dir="ltr">{now.matched} / {now.total}</bdi>
      {prior&&<> · {t('Previously','בעבר')} <bdi dir="ltr">{prior.matched} / {prior.total}</bdi></>}
    </div>
    <div className="sdWatchScroll sdQuality sdCalculation">
      <table>
        <thead><tr><th>{t('Calculation','חישוב')}</th><th>{t('Latest','אחרון')}</th>
          {prior&&<><th>{t('Previous','קודם')}</th><th>{t('Change','שינוי')}</th></>}
          <th>{t('Missing','חסרים')}</th>{prior&&<th>{t('Missing before','חסרים בעבר')}</th>}</tr></thead>
        <tbody>{spec.metrics.map((m,i)=>{
          const current=now.results[i],last=prior?.results[i]
          const value=amount(m.op,current,now.matched)
          const earlier=last&&prior?amount(m.op,last,prior.matched):null
          const change=value!==null&&earlier!==null?exactDifference(value,earlier):undefined
          return <tr key={i}>
            <th scope="row">{label(m,he)}</th>
            <td dir="ltr">{value??'—'}</td>
            {last&&<><td dir="ltr">{earlier??'—'}</td><td dir="ltr">{change??'—'}</td></>}
            <td dir="ltr">{current.missing}</td>{last&&<td dir="ltr">{last.missing}</td>}
          </tr>
        })}</tbody>
      </table>
    </div>
    <p>{t('Missing counts refer to matching rows. A dash means there is no value or no exact decimal difference. Averages may be shown as fractions.',
      'ספירת החסרים מתייחסת לשורות התואמות. מקף מציין שאין ערך או שאין הפרש עשרוני מדויק. ממוצעים עשויים להופיע כשברים.')}</p>
  </>
}
