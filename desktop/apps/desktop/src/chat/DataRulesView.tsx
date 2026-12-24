import {ChevronDown} from 'lucide-react'
import {dataCount,duration} from './dataDisplay'
import {compared,formulaDirection,ruleFormula,ruleReason,ruleRows,rulesParagraphs,ruleSummary,ruleText,valueDirection,
  type Part,type RulesProof,type TableRule,type TableRules} from './dataRuleProof'
import type {DataReceipt} from './dataTypes'
import {copyDataRows} from './documentContext'
import type {Locale} from './kinds'
import {CopyButton} from './Markdown'

// Names and values come from the file. They are always plain text.
function Parts({parts}:{parts:Part[]}){
  return <>{parts.map((p,i)=>{
    if(typeof p==='string')return p
    if('strong' in p)return <strong key={i}><Parts parts={p.strong}/></strong>
    if('formula' in p)return <strong key={i} className="sdRuleFormula" dir={formulaDirection(p.formula)}><Parts parts={p.formula}/></strong>
    return 'name' in p?<bdi key={i}>{p.name}</bdi>:<bdi key={i} dir={valueDirection(p.value)}>{p.value}</bdi>
  })}</>
}
export function RulesAnswer({d,p,locale}:{d:DataReceipt,p:RulesProof,locale:Locale}){
  return <div className="sdMarkdown sdDataAnswer sdRules" dir={locale==='he'?'rtl':'ltr'}>
    {rulesParagraphs(d,p,locale).map((parts,i)=><p key={i}><Parts parts={parts}/></p>)}</div>
}

function Table({columns,rows,label}:{columns:{name:string,letter?:string,own?:boolean}[],rows:string[][],label:string}){
  const numeric=columns.map((_,i)=>rows.length>0&&rows.every(r=>!r[i]||/^[-≈\s\d.,:%]+$/u.test(r[i])))
  return <div className="sdDataTable" tabIndex={0} role="region" aria-label={label}>
    <table>
      <thead><tr>{columns.map((c,i)=><th key={i} scope="col" data-numeric={numeric[i]} dir="auto">
        <bdi>{c.name}{c.letter&&<span className="sdRuleLetter"> {c.letter}</span>}</bdi></th>)}</tr></thead>
      <tbody>{rows.map((row,i)=><tr key={i}>{row.map((x,j)=><td key={j} data-numeric={numeric[j]} data-own={columns[j].own}
        dir={numeric[j]?'ltr':'auto'}>{x}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

function Disagreeing({p,r,locale,several}:{p:TableRules,r:TableRule,locale:Locale,several:boolean}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const table=ruleRows(p,r,locale),all=r.rows.length===r.disagree
  const title=t('Rows that disagree','שורות שלא מתאימות'),count=(n:number)=>dataCount(n,locale)
  return <>
    <header>
      <strong>{title} · <bdi dir="ltr">{all?count(r.disagree):count(r.rows.length)+' / '+count(r.disagree)}</bdi></strong>
      {several&&<bdi dir={formulaDirection(ruleFormula(p,r,locale))} title={ruleText(p,r,locale)}><Parts parts={ruleFormula(p,r,locale)}/></bdi>}
      <CopyButton label={t('Copy these rows','העתקת השורות')} locale={locale} text={()=>copyDataRows(table.copy)}/>
    </header>
    <Table {...table} label={title+' · '+ruleText(p,r,locale)}/>
  </>
}

export function RulesPanel({d,p,locale}:{d:DataReceipt,p:RulesProof,locale:Locale}){
  if(!compared(p))return null
  const t=(en:string,he:string)=>locale==='he'?he:en,count=(n:number)=>dataCount(n,locale)
  const off=p.rules.filter(r=>r.rows.length),given=!!d.plan.rules!.given,c=p.coverage,summary=ruleSummary(p,locale)
  const equal=d.plan.rules!.show==='equal',used=new Set(p.rules.flatMap(r=>r.used))
  const cells=(pick:'missing'|'odd'|'tails')=>p.columns.reduce((sum,column,i)=>sum+(!used.size||used.has(i)?column[pick]:0),0)
  const listed=new Set(p.omitted.map(o=>o.why)),others=Object.entries(p.left).filter(([why])=>!listed.has(why as never)) as [Parameters<typeof ruleReason>[0],number][]
  const title=t('What was checked','מה נבדק')
  return <section className="sdDataResult sdRulePanel" aria-label={t('Rules of the table','הכללים בטבלה')}>
    {off.map((r,i)=><Disagreeing key={i} p={p} r={r} locale={locale} several={p.rules.length>1}/>)}
    {equal&&p.rules.length>0&&<>
      <header><strong>{t('Equal columns','עמודות שוות')}</strong>
        <CopyButton label={t('Copy results','העתקת התוצאות')} locale={locale} text={()=>copyDataRows(summary)}/></header>
      <Table columns={summary.columns.map(name=>({name}))} rows={summary.rows} label={t('Equal columns','עמודות שוות')}/>
    </>}
    <details className="sdDataProof">
      <summary><ChevronDown size={15} aria-hidden/>{title}<span><bdi>{duration(d.elapsedMs,locale)}</bdi></span></summary>
      <div className="sdDataCounts"><dl>
        <div><dt>{t('File','קובץ')}</dt><dd><bdi>{p.name}</bdi></dd></div>
        {p.sheet&&<div><dt>{t('Sheet','גיליון')}</dt><dd><bdi>{p.sheet}</bdi></dd></div>}
        <div><dt>{t('Rows checked','שורות שנבדקו')}</dt><dd dir="ltr">{p.rows<p.total?count(p.rows)+' / '+count(p.total):count(p.rows)}</dd></div>
        <div><dt>{p.header?t('Row with the column names','השורה של שמות העמודות'):t('Column names','שמות העמודות')}</dt>
          <dd>{p.header?<bdi dir="ltr">{p.header}</bdi>:t('None found, letters are used','לא נמצאו, ולכן מוצגות אותיות')}</dd></div>
        {!given&&c&&<>
          <div><dt>{t('Combinations of columns tested','צירופי עמודות שנבדקו')}</dt><dd dir="ltr">{c.examined<c.combinations?count(c.examined)+' / '+count(c.combinations):count(c.examined)}</dd></div>
          {c.rows<p.rows&&<div><dt>{t('Rows used to find rules, at least','שורות ששימשו למציאת כללים, לפחות')}</dt><dd dir="ltr">{count(c.rows)}</dd></div>}
        </>}
        {!given&&!!p.weak&&<div><dt>{t('Patterns left out for weak support','דפוסים שהושמטו כי התמיכה בהם חלשה')}</dt><dd dir="ltr">{count(p.weak)}</dd></div>}
        {!!cells('odd')&&<div><dt>{t('Cells without a readable number or date','תאים ללא מספר או תאריך קריא')}</dt><dd dir="ltr">{count(cells('odd'))}</dd></div>}
        {!!cells('tails')&&<div><dt>{t('Cells rounded to 15 digits, as in Excel','תאים שעוגלו ל־15 ספרות, כמו ב־Excel')}</dt><dd dir="ltr">{count(cells('tails'))}</dd></div>}
        {!!p.hidden&&<div><dt>{t('Hidden rows or cells not read','שורות או תאים מוסתרים שלא נקראו')}</dt><dd dir="ltr">{count(p.hidden)}</dd></div>}
      </dl></div>
      {!equal&&p.rules.length>0&&<Table columns={summary.columns.map(name=>({name}))} rows={summary.rows} label={t('Rules and proven limits','כללים וגבולות מוכחים')}/>}
      {!given&&<>
        <p><strong>{t('Columns compared','עמודות שהושוו')} · <bdi dir="ltr">{count(p.columns.length)}</bdi></strong>{' '}
          {p.columns.map((v,i)=><span key={v.index}>{i?', ':''}<bdi>{v.name} <span className="sdRuleLetter">{v.letter}</span></bdi></span>)}</p>
        {(p.omitted.length>0||others.length>0)&&<p><strong>{t('Columns left out','עמודות שלא נבדקו')}</strong>{' '}
          {p.omitted.map((o,i)=><span key={o.index}>{i?', ':''}<bdi>{o.name}</bdi> ({ruleReason(o.why,locale)})</span>)}
          {others.map(([why,n],i)=><span key={why}>{i||p.omitted.length?', ':''}<bdi dir="ltr">{count(n)}</bdi> {t('with','עם')} {ruleReason(why,locale)}</span>)}</p>}
      </>}
      <small>{p.rules.length?t('The file was read a second time and every rule was calculated again by separate code. Both gave the same counts and the same rows.',
        'הקובץ נקרא פעם נוספת, וקוד נפרד חישב מחדש כל כלל. שתי הבדיקות נתנו אותן ספירות ואותן שורות.'):
        t('Without a rule there is nothing to say about single rows.','בלי כלל אין מה לומר על שורות בודדות.')}</small>
      <small>{t('Source version','גרסת מקור')} · <bdi dir="ltr" title={d.version}>{d.version.split(':').map(v=>v.slice(0,12)).join(' · ')}</bdi></small>
    </details>
  </section>
}
