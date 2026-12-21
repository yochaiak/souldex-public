import {WatchCalculation,type Calculation} from './WatchCalculation'
import type {Recheck} from './dataRecheck'
import {useState} from 'react'
import type {Locale} from './kinds'

type Counts={rows:string,header:boolean|null,fields:{name:string,missing:string,present:string}[]}
export type Inventory={calculation?:Calculation,quality?:Counts,at:number,version:string,files:number,skipped:number,bytes:string,
  formats:Record<string,number>,formatBytes:Record<string,string>}

// These commands open a live local report. They never create, activate or
// modify a schedule, and their results stay out of saved model context.
export function watchQuestion(raw:string){
  const text=raw.normalize('NFKC').trim().replace(/[?!.]+$/u,'').replace(/\s+/gu,' ')
  return /^(?:please )?(?:(?:open|show|inspect)(?: me)? (?:my |the )?(?:background checks|monitored folders|scheduled checks|scheduled data checks|scheduled quality checks|scheduled calculations|scheduled investigations|folder changes|file changes|folder history)|what (?:has )?changed in (?:my |the )?(?:monitored|watched|scheduled) (?:files|folders|sources))$/iu.test(text)||
    /^(?:(?:פתח|הצג|הראה)(?: לי)? (?:את )?(?:בדיקות הרקע|הבדיקות ברקע|הבדיקות המתוזמנות|בדיקות הנתונים המתוזמנות|החישובים המתוזמנים|היסטוריית התיקיות|השינויים בתיקיות|התיקיות שבמעקב)|מה (?:השתנה|התעדכן) ב(?:תיקיות|קבצים|מקורות) (?:שבמעקב|שאני עוקב אחריהם|שאני עוקבת אחריהם|שבפיקוח))$/u.test(text)
}
export function WatchHistory({history,locale,expanded,spec}:{spec?:Recheck,history:Inventory[],locale:Locale,expanded:boolean}){
  const [baseline,compare]=useState('')
  if(!history.length)return null
  const current=history[0],previous=history.slice(1)
  // A monitored directory can return to an earlier manifest (A→B→A).
  // The same source version may therefore represent two observations.
  const options=previous.map((item,index)=>{
    const same=previous.filter(x=>x.version===item.version)
    const occurrence=same.length>1?same.indexOf(item)+1:0
    return {item,occurrence,id:occurrence?`${item.version}:${index}`:item.version}
  })
  const comparison=options.find(x=>x.id===baseline)??options[0]
  const before=comparison?.item
  const t=(en:string,he:string)=>locale==='he'?he:en
  const language=locale==='he'?'he-IL':'en-US'
  const count=(n:string|number)=>BigInt(n).toLocaleString(language)
  const delta=(a:string|number,b:string|number)=>{
    const change=BigInt(a)-BigInt(b)
    return (change>0n?'+':'')+change.toLocaleString(language)
  }
  const timestamp=(x:Inventory)=>new Date(1000*x.at).toLocaleString(language,{dateStyle:'short',timeStyle:'short'})
  const now=current.quality,then=before?.quality
  const rowChange=then&&now&&then.header===now.header
  const fields=new Map(now?.fields.map(f=>[f.name,f]))
  const old=new Map(then?.fields.map(f=>[f.name,f]))
  const columns=Array.from(new Set([...fields.keys(),...old.keys()]))
  const formats=Array.from(new Set([...Object.keys(before?.formats??{}),...Object.keys(current.formats)])).sort()
  const note=before&&formats.every(k=>current.formats[k]===before.formats[k]&&current.formatBytes[k]===before.formatBytes[k])&&
    current.skipped===before.skipped
  return <details className="sdWatchHistory" open={expanded||undefined}>
    <summary>{spec&&current.calculation?t('Calculation history','היסטוריית חישובים'):now?<>{t('Rows','שורות')} · {count(now.rows)} · {t('Columns','עמודות')} · {count(fields.size)}</>:
      <>{t('File counts and sizes','מספר הקבצים ונפחם')} · {count(current.files)}</>}</summary>
    <small>{t('Latest source observation','תצפית המקור האחרונה')} · {timestamp(current)}</small>
    {before?<label>{t('Compare with','השוואה לגרסה מיום')}
      <select value={comparison.id} onChange={e=>compare(e.target.value)}>
        {options.map(({item,id,occurrence})=><option key={id} value={id}>
          {timestamp(item)} · {item.version.slice(0,8)}{occurrence?` · ${t('Observation','תצפית')} ${occurrence}`:''}
        </option>)}
      </select></label>:<p>{t('A comparison will appear after a change.','ההשוואה תופיע לאחר שינוי.')}</p>}
    {spec&&current.calculation&&<WatchCalculation spec={spec} locale={locale} now={current.calculation} prior={before?.calculation}/>}
    {now&&<>
      <div className="sdWatchRows">
        {t('Rows','שורות')} <bdi dir="ltr">{count(now.rows)}</bdi>
        {then&&<> · {t('Previously','בעבר')} <bdi dir="ltr">{count(then.rows)}</bdi></>}
        {rowChange&&<> · {t('Net change','שינוי נטו')} <bdi dir="ltr">{delta(now.rows,then.rows)}</bdi></>}
      </div>
      {then&&!rowChange&&<p>{t('Header detection changed. Counts are shown without differences.',
        'זיהוי הכותרות השתנה. הספירות מוצגות ללא הפרשים.')}</p>}
      <div className="sdWatchScroll sdQuality">
        <table>
          <thead><tr><th>{t('Column','עמודה')}</th><th>{t('Present','קיימים')}</th>
            <th>{t('Missing','חסרים')}</th>{then&&<th>{t('Missing before','חסרים בעבר')}</th>}
            {rowChange&&<th>{t('Change in missing','שינוי בחסרים')}</th>}</tr></thead>
          <tbody>{columns.map(name=>{
            const a=fields.get(name),b=old.get(name)
            return <tr key={name}><th scope="row"><bdi>{name}</bdi></th>
              <td dir="ltr">{a?count(a.present):'—'}</td>
              <td dir="ltr">{a?count(a.missing):'—'}</td>
              {then&&<td dir="ltr">{b?count(b.missing):'—'}</td>}
              {rowChange&&<td>{a&&b?<bdi dir="ltr">{delta(a.missing,b.missing)}</bdi>:
                a?t('Added','נוספה'):t('Removed','הוסרה')}</td>}</tr>
          })}</tbody>
        </table>
      </div>
      <p>{t('Missing means NULL in the parsed table. Each column was checked against the full row count.',
        'ערך חסר הוא NULL בטבלה שנקראה. הספירה בכל עמודה נבדקה מול מספר השורות המלא.')}
        {now.header!==null&&' '+(now.header?t('The first record was read as headers.','הרשומה הראשונה נקראה ככותרות.'):
          t('The first record was counted as data.','הרשומה הראשונה נספרה כנתונים.'))}</p>
      {then&&<small>{t('Columns are matched by their parsed names.','העמודות מותאמות לפי השמות שנקראו מהטבלה.')}</small>}
    </>}
    <div className="sdWatchScroll">
      <table>
        <thead><tr><th>{t('Format','סוג')}</th><th>{t('Files','קבצים')}</th>
          {before&&<th>{t('Net change','שינוי נטו')}</th>}<th>{t('Bytes','בתים')}</th>{before&&<th>{t('Net change','שינוי נטו')}</th>}</tr></thead>
        <tbody>
          {[...formats,''].map(k=>{
            const n=k?(current.formats[k]??0):current.files
            const bytes=k?(current.formatBytes[k]??'0'):current.bytes
            return <tr key={k}>
              <th scope="row">{k?k.toUpperCase():t('Total','סה״כ')}</th>
              <td dir="ltr">{count(n)}</td>
              {before&&<td dir="ltr">{delta(n,k?(before.formats[k]??0):before.files)}</td>}
              <td dir="ltr">{count(bytes)}</td>
              {before&&<td dir="ltr">{delta(bytes,k?(before.formatBytes[k]??'0'):before.bytes)}</td>}
            </tr>
          })}
        </tbody>
      </table>
    </div>
    {(current.skipped>0||!!before?.skipped)&&<small>{t('Excluded entries','פריטים שלא נכללו')} · {count(current.skipped)}
      {before&&<> · {t('Previously','בעבר')} {count(before.skipped)}</>}</small>}
    {note&&<p>{t('File metadata changed. File counts and sizes stayed the same.',
      'נתוני הקבצים השתנו. מספר הקבצים ונפחם נשארו זהים.')}</p>}
    <p>{t('Counts cover supported files. Net change cannot distinguish edits, moves or replacements.',
      'הספירה כוללת קבצים נתמכים. שינוי נטו אינו מבחין בין עריכה, העברה והחלפה.')}</p>
    <details><summary>{t('Source versions','גרסאות המקור')}</summary>
      {[current,...(before?[before]:[])].map((v,i)=><div key={i}><small>{timestamp(v)}</small>
        <code dir="ltr">{v.version}</code></div>)}
    </details>
  </details>
}
