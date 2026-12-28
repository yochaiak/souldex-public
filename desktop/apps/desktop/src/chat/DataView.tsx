import {IndexWorkspace} from './IndexWorkspace'
import {OriginalSource} from './OriginalSource'
import {DecisionView} from './CollectionView'
import {memo,useLayoutEffect,useRef,useState} from 'react'
import {Database,FolderOpen,HardDrive,RefreshCw,X,ChartColumn,Table2,ChevronDown} from 'lucide-react'
import type {Controller,Locale} from './kinds'
import {dataError,dataPhase} from './dataBridge'
import {dataCount,dataSize,dataNotice,duration,citationLocation,metricCaptions,type MetricCaption} from './dataDisplay'
import {DataRecovery} from './dataRecovery'
import {DataVerifier} from './dataVerification'
import type {DataAction,DataComparison,DataReceipt,DatasetRef,DataStep} from './dataTypes'
import {stepOffset} from './dataTypes'
import {chartValues} from './dataTurn'
import {comparisonGroup,copyDataRows,programLabel} from './documentContext'
import {shownRows,withoutTail} from './dataDigits'
import {CopyButton} from './Markdown'
import {financeMetricGuide,financeMetricTemplate} from './financeCatalog'
import {foreignEvidenceWarning,verifiedForeignKeys,verifiedForeignReconciliation} from './dataKeyDiscovery'
import {projectivePole,projectiveTable,projectiveText,projectiveWarning,verifiedProjective} from './dataProjectiveProof'
import {fractionalLawTable,fractionalLawText,fractionalLawWarning,verifiedFractionalLaw} from './dataFractionalLawProof'
import {crossSourcePole,crossSourceTable,crossSourceText,sourceLawText,sourceLawWarning,verifiedCrossSourceLaw,verifiedSourceLaw} from './dataSourceLawProof'
import {compositionPole,compositionTable,compositionText,lawCompositionWarning,verifiedLawComposition} from './dataLawComposition'
import {rulesWarning,verifiedRules} from './dataRuleProof'
import {RulesAnswer,RulesPanel} from './DataRulesView'
import './data.css'

export function DataPicker({c,locale,disabled,transfer,pending,attached}:{
  c:Controller,locale:Locale,disabled:boolean,transfer:(id:string)=>void,pending:(active:boolean)=>void,attached:()=>void
}){
  const panel=useRef<HTMLDialogElement>(null)
  const [open,show]=useState(false)
  useLayoutEffect(()=>{if(open)panel.current?.showModal()},[open])
  const [db,showDB]=useState(false)
  const [driver,choose]=useState<'postgres'|'mysql'>('postgres')
  const [notice,setNotice]=useState(false)
  const t=(a:string,b:string)=>locale==='he'?b:a
  const title=t('Analyze data','ניתוח נתונים')
  const sources=c.active?.datasets??[]
  async function apply(action:DataAction){
    panel.current?.close()
    setNotice(false)
    pending(true)
    try{
      if(!await c.manageData?.(action,transfer))return
      if(action.op==='scratch'||action.op==='default_workspace'||action.op==='index_workspace')setNotice(true)
      if(action.op==='pick'||action.op==='connect')attached()
    }finally{pending(false)}
  }
  return <>
    <button type="button" disabled={disabled} aria-label={title} title={title} onClick={()=>{
      showDB(false);show(true)
    }}><Database size={18}/><span className="sdAnalyzeLabel">{title}</span></button>
    {open&&<dialog ref={panel} className="sdDataDialog" aria-label={title} onClose={()=>{show(false);showDB(false)}}>
      <header><strong>{title}</strong><button type="button" aria-label={t('Close','סגירה')} onClick={()=>panel.current?.close()}><X size={17}/></button></header>
      {db?<form autoComplete="off" onSubmit={e=>{
        e.preventDefault()
        const form=e.currentTarget,values=new FormData(form)
        const get=(s:string)=>String(values.get(s)??'')
        void apply({op:'connect',driver,port:Number(get('port')),database:get('database'),schema:get('schema'),
          user:get('user'),password:get('secret'),table:get('table')})
        form.reset()
      }}>
        <p>{t('Read-only access on this Mac. The password is stored in Keychain.','גישה לקריאה בלבד במחשב זה. הסיסמה נשמרת בצרור המפתחות.')}</p>
        <label>{t('Server','שרת')}<select dir="ltr" value={driver} onChange={e=>choose(e.target.value==='mysql'?'mysql':'postgres')}>
          <option value="postgres">PostgreSQL · 127.0.0.1</option><option value="mysql">MySQL · 127.0.0.1</option></select></label>
        <label>{t('Port','יציאה')}<input dir="ltr" key={driver} name="port" type="number" min="1" max="65535" defaultValue={driver==='postgres'?5432:3306} required/></label>
        <label>{t('Database','מסד נתונים')}<input dir="auto" name="database" required/></label>
        {driver==='postgres'&&<label>{t('Schema','סכמה')}<input dir="auto" name="schema" defaultValue="public"/></label>}
        <label>{t('Table','טבלה')}<input dir="auto" name="table" required/></label>
        <label>{t('User','משתמש')}<input dir="auto" name="user" autoComplete="off" required/></label>
        <label>{t('Password','סיסמה')}<input dir="ltr" name="secret" type="password" autoComplete="new-password" required/></label>
        <button className="sdPrimary" type="submit">{t('Connect','חיבור')}</button>
      </form>:<>
        <p>{t('Ask about records, compare files or calculate totals. Data stays on this Mac and selected drives.','אפשר להשוות קבצים, לחשב סכומים ולשאול על רשומות. הנתונים נשארים במחשב ובכוננים שנבחרו.')}</p>
        <button type="button" onClick={()=>void apply({op:'pick',locale})}><FolderOpen size={19}/>{t('Choose files or folders','בחירת קבצים או תיקיות')}</button>
        <button type="button" onClick={()=>showDB(true)}><Database size={19}/>{t('Connect a local database','חיבור למסד נתונים מקומי')}</button>
        <details className="sdFinanceMetricHelp">
          <summary>{t('Financial metric templates','תבניות למדדים כספיים')}</summary>
          <p>{t('Define a reusable sum and run it for a specified period. Each run verifies the record key, source versions and calculation.',
            'הגדירו סכום לשימוש חוזר והפעילו אותו לתקופה מסוימת. בכל הפעלה נבדקים מפתח הרשומה, גרסאות המקורות והחישוב.')}</p>
          {(['define','run'] as const).map(command=>{
            const define=command==='define',example=financeMetricTemplate(locale,command)
            const label=define?t('Define metric','הגדר מדד'):t('Run metric','הרץ מדד')
            return <section key={command} aria-label={label}>
              <p>{financeMetricGuide(locale,command)}</p>
              <div className="sdFinanceMetricCopy"><strong>{label}</strong>
                <CopyButton text={example} locale={locale} showLabel
                  label={define?t('Copy definition','העתקת הגדרה'):t('Copy run command','העתקת פקודת הפעלה')}/></div>
              <pre dir={locale==='he'?'rtl':'ltr'} lang={locale}>{example}</pre>
            </section>
          })}
        </details>
        <button type="button" onClick={()=>void apply({op:'scratch',locale})}><HardDrive size={19}/>{t('Choose working folder','בחירת תיקיית עבודה')}</button>
        <small>{notice?t('Working folder selected','נבחרה תיקיית עבודה'):t('Use an external drive for large indexes and temporary files.','לאינדקסים גדולים ולקבצים זמניים בחרו כונן חיצוני.')}</small>
        <IndexWorkspace locale={locale} owner={c.active?.id} apply={apply}/>
        {!!sources.length&&<button type="button" onClick={()=>void apply({op:'list'})}><RefreshCw size={16}/>{t('Refresh sources','רענון מקורות')}</button>}
      </>}
    </dialog>}
  </>
}

// Resolve only the receipt rendered beside this answer. A later turn can
// reuse the same passage numbers with entirely different sources.
function reveal(button:HTMLElement,ref:string){
  const answer=button.closest('.sdResponse')
  const panel=answer?.querySelector('.sdDecision')
  if(panel&&ref.startsWith('S')){
    panel.dispatchEvent(new CustomEvent('open-evidence',{detail:Number(ref.slice(1))-1}))
    return
  }
  const target=answer?.querySelector<HTMLDetailsElement>('details[data-evidence="'+ref+'"]')
  if(!target&&ref.startsWith('Q')){
    answer?.querySelector('.sdDataStepIndex')?.dispatchEvent(new CustomEvent('step-request',{detail:Number(ref.slice(1))}))
    return
  }
  if(!target)return
  const parent=target.parentElement?.closest('details')
  if(parent)parent.open=true
  target.open=true
  const summary=target.querySelector('summary')
  summary?.focus({preventScroll:true})
  summary?.scrollIntoView({block:'center',inline:'nearest'})
}

const numberCell=/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i
const numberRatio=/^(?:\d+|\d{1,3}(?:,\d{3})+) \/ (?:\d+|\d{1,3}(?:,\d{3})+)$/
const exactFraction=/^-?\d+\/[1-9]\d*$/u

// The tally is emitted as plain text in the receipt. Preserve the exact
// numerator and denominator as one directional unit inside an RTL answer.
function tallyLine(d:DataReceipt,text:string){
  const row=/^(Matching rows|Matching passages|Passages indexed|Tables and documents|Result rows shown|Completed queries|שורות תואמות|קטעים תואמים|קטעים באינדקס|טבלאות ומסמכים|שורות תוצאה מוצגות|שאילתות שהושלמו) · (\d+ \/ \d+)$/.exec(text)
  if(!row)return
  const [,label,value]=row
  let expected=d.matched+' / '+d.total
  if(label==='Completed queries'||label==='שאילתות שהושלמו'){
    if(!d.investigation?.compiled)return
    const count=stepOffset(d)+d.investigation.steps.length
    expected=count+' / '+(count+(d.investigation.remaining??0))
  }
  return value===expected?{label,value}:undefined
}

function Caption({label,fields}:MetricCaption){
  return <>{label}{!!fields.length&&<> (<bdi dir="ltr">{fields.map((name,i)=>
    <span key={i}>{i?', ':''}<bdi>{name}</bdi></span>)}</bdi>)</>}</>
}

// Match the complete scalar line emitted by dataTurn, including the original
// value. Never replace words inside an interpretation, quotation or citation.
function metricLines(d:DataReceipt,locale:Locale){
  if(d.rows.length!==1||d.columns.length>6)return
  const captions=metricCaptions(d,locale)
  if(!captions)return
  const lines=new Map<string,{caption:MetricCaption,value:string}|null>(),shown=shownRows(d)[0]
  captions.forEach((caption,i)=>{
    const value=d.rows[0][i]??'∅',text=shown[i]??'∅'
    if(value!=='∅'&&!numberCell.test(value))return
    const name=d.columns[i].replace(/[\p{C}\[\]<>*_#~|]/gu,' ').slice(0,260)
    // Answers saved before 0.77.1 hold the number with its tail.
    for(const line of new Set([value,text].map(x=>name+' · **'+x+'**'))){
      // Distinct columns can coincide after punctuation removal. Keep
      // ambiguous lines and clipped labels in their original presentation.
      lines.set(line,!caption||lines.has(line)||d.columns[i].length>260||
        /[<>]|\[[SQ]\d+\]/.test(d.columns[i])?null:{caption,value:text})
    }
  })
  return lines
}

// Findings are plain text. Only the renderer's scalar emphasis and
// validated references can create elements, never content from a source.
export const DataAnswer=memo(function DataAnswer({d,text,locale,owner}:{d:DataReceipt,text:string,locale:Locale,owner?:string}){
  const he=locale==='he'
  // DataView reports the invalid evidence once. Do not also present the
  // previously saved narrative as verified when its typed receipt fails.
  if(foreignEvidenceWarning(d,locale)||projectiveWarning(d,locale,owner)||fractionalLawWarning(d,locale,owner)||lawCompositionWarning(d,locale,owner)||sourceLawWarning(d,locale,owner)||rulesWarning(d,locale,owner))return null
  const rules=verifiedRules(d,owner)
  if(rules)return <RulesAnswer d={d} p={rules} locale={locale}/>
  const projective=verifiedProjective(d,owner)
  const fractional=verifiedFractionalLaw(d,owner)
  const composed=verifiedLawComposition(d,owner)
  const sourceLaw=verifiedSourceLaw(d,owner),crossSource=verifiedCrossSourceLaw(d,owner)
  if(sourceLaw)text=sourceLawText(sourceLaw,locale)
  else if(crossSource)text=crossSourceText(crossSource,locale)
  else if(projective)text=projectiveText(projective,locale)
  else if(fractional)text=fractionalLawText(fractional,locale)
  else if(composed)text=compositionText(composed,locale)
  const lines=metricLines(d,locale)
  function part(s:string,i:number){
    if(i%2===0)return s.replace(/\\([\\*_#~|])/g,'$1')
    if(s.startsWith('**')){
      const value=s.slice(2,-2)
      return <strong key={i} dir={numberCell.test(value)||numberRatio.test(value)||
        (d.verification?.affine||d.verification?.polynomial||projective||composed||sourceLaw||crossSource)&&exactFraction.test(value)?'ltr':undefined}>{value}</strong>
    }
    const ref=s.slice(1,-1),n=Number(ref.slice(1))-1
    const step=ref[0]==='Q'&&Number.isSafeInteger(n)?d.investigation?.steps[n-stepOffset(d)]:undefined
    const source=ref[0]==='S'?d.citations[n]:undefined
    if(!step&&!source)return s
    const label=source?(he?'הצגת מקור ':'View source '):(he?'הצגת שלב ':'View step ')
    const title=source?source.name+' · '+citationLocation(source,locale):step?.title
    return <button key={i} type="button" dir="ltr" className="sdCite" data-reference={ref} title={title}
      aria-haspopup={source&&d.decision?'dialog':undefined}
      aria-label={label+ref+' · '+title} onClick={e=>reveal(e.currentTarget,ref)}>{s}{source?.ocr?' OCR':''}</button>
  }
  return <div className="sdMarkdown sdDataAnswer">{text.split(/\n{2,}/).map((paragraph,i)=>{
    const line=lines?.get(paragraph)
    if(line)return <p dir="rtl" key={i}><Caption {...line.caption}/> · <strong dir="ltr">{line.value}</strong></p>
    const tally=tallyLine(d,paragraph)
    if(tally)return <p dir="auto" key={i}>{tally.label} · <bdi dir="ltr">{tally.value}</bdi></p>
    return <p dir="auto" key={i}>{paragraph.split(/(\*\*[^*\n]+\*\*|\[[SQ][1-9]\d*\])/g).map(part)}</p>
  })}</div>
})

function ResultTable({d,locale,captions,fractions,undefinedLabel}:{d:Pick<DataReceipt,'columns'|'rows'>,locale:Locale,
  captions?:ReturnType<typeof metricCaptions>,fractions?:boolean,undefinedLabel?:string|((row:number,column:number)=>string)}){
  const numeric=d.columns.map((_,i)=>d.rows.length>0&&d.rows.every(r=>r[i]===null||numberCell.test(r[i]!)||fractions&&exactFraction.test(r[i]!)))
  return <div className="sdDataTable" tabIndex={0} role="region" aria-label={locale==='he'?'טבלת תוצאות':'Results table'}>
    <table>
      <thead><tr>{d.columns.map((name,i)=>{
        const caption=captions?.[i]
        return <th key={i} scope="col" data-numeric={numeric[i]} dir={caption?'rtl':'auto'}
          title={caption?name:undefined}>{caption?<Caption {...caption}/>:name}</th>
      })}</tr></thead>
      <tbody>{d.rows.map((row,i)=><tr key={i}>{row.map((x,j)=><td key={j} data-numeric={numeric[j]}
        dir={x===null&&undefinedLabel?'auto':numeric[j]?'ltr':'auto'}>{x??(typeof undefinedLabel==='function'?undefinedLabel(i,j):undefinedLabel)??'∅'}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

function Results({d,locale,step}:{d:DataReceipt,locale:Locale,step?:DataStep}){
  const t=(a:string,b:string)=>locale==='he'?b:a
  // Only translate system-generated headings. Preserve the original names
  // and values in user tables, copied results and the stored receipt.
  const relationAmounts=!step&&d.verification?.relation?.reconciliation
  const headings=relationAmounts&&d.columns.join(',')==='joined_rows,matched_rows,valid_rows,left_total_minor,right_total_minor,difference_minor,equal_rows,different_rows,absolute_difference_minor,first_excess_minor,second_excess_minor'?
    [t('Joined rows','שורות משויכות'),t('Matched rows','שורות מותאמות'),t('Verified rows','שורות מאומתות'),t('First total','סכום ראשון'),t('Second total','סכום שני'),
      t('Difference','הפרש'),t('Equal amounts','סכומים שווים'),t('Different amounts','סכומים שונים'),t('Absolute difference','הפרש מוחלט'),
      t('First excess','יתרה ראשונה'),t('Second excess','יתרה שנייה')]:
    step||locale!=='he'?undefined:d.frequency?['ביטויים שונים','מסמכים']:
    d.plan.inventory==='files'?['סוג קובץ','קבצים','בתים']:
    d.collectionOverview?['מזהה','מקור','שדות','שורות']:
    d.documentStats&&d.columns[0]==='ID'?['מזהה','מקור','קטעים']:
    d.plan.kind==='overview'&&d.columns.join(',')==='Source,Fields,Records'?['מקור','שדות','רשומות']:undefined
  const values={columns:headings??(step??d).columns,rows:shownRows(step??d)}
  const captions=step||headings?undefined:metricCaptions(d,locale)
  const chart=chartValues(step?{...d,...step}:d)
  const numeric=d.plan.kind==='investigate'&&chart?.labels.every(x=>x.trim()&&Number.isFinite(Number(x)))
  const [view,display]=useState<'chart'|'table'>(step||numeric?'table':'chart')
  const low=chart?Math.min(0,...chart.values):0
  const span=chart?(Math.max(0,...chart.values)-low)||1:1
  const title=values.columns.map((name,i)=>{
    const caption=captions?.[i]
    return caption?caption.label+(caption.fields.length?' ('+caption.fields.join(', ')+')':''):name
  }).join(' · ')
  const copy=t('Copy results','העתקת התוצאות')
  const tableLabel=t('Table','טבלה'),chartLabel=t('Chart','תרשים')
  if(!values.columns.length)return null
  return <>
    <header>
      <bdi title={title} dir={captions?'rtl':'auto'}>{captions?values.columns.map((name,i)=>{
        const caption=captions[i]
        return <span key={i}>{i?' · ':''}{caption?<Caption {...caption}/>:<bdi>{name}</bdi>}</span>
      }):title}</bdi>
      {chart&&<div className="sdDataToggle" role="group" aria-label={t('Result view','תצוגת תוצאות')}>
        <button type="button" aria-label={chartLabel} title={chartLabel} aria-pressed={view==='chart'} onClick={()=>display('chart')}><ChartColumn size={16}/></button>
        <button type="button" aria-label={tableLabel} title={tableLabel} aria-pressed={view==='table'} onClick={()=>display('table')}><Table2 size={16}/></button>
      </div>}
      <CopyButton label={copy} locale={locale} text={()=>copyDataRows({columns:(step??d).columns,rows:(step??d).rows.map(r=>r.map(x=>x===null?x:withoutTail(x)))})}/>
    </header>
    {chart&&view==='chart'?<div className="sdDataBars" role="list" aria-label={title} tabIndex={0}>
      {chart.values.map((v,i)=><div key={i} role="listitem" title={values.rows[i].join(' · ')}>
        <bdi>{values.rows[i][0]??'∅'}</bdi>
        <span aria-hidden="true">
          <i data-negative={v<0} style={{insetInlineStart:(Math.min(v,0)-low)/span*100+'%',width:Math.abs(v)/span*100+'%'}}/>
          <em style={{insetInlineStart:-low/span*100+'%'}}/>
        </span>
        <bdi dir="ltr">{values.rows[i][1]}</bdi>
      </div>)}</div>:<ResultTable d={values} locale={locale} captions={captions}/>}
    {!values.rows.length&&<small>{step?.preview?t('Only the calculation was saved.','רק החישוב נשמר.'):t('No results','אין תוצאות')}</small>}
  </>
}

type Inspection={owner:string,sources:DatasetRef[],d:DataReceipt,locale:Locale}

function SourceRows({owner,sources,d,locale}:Inspection){
  const [selected,choose]=useState(-1)
  const [result,show]=useState<DataReceipt>()
  const [message,notify]=useState('')
  const [activity,setActivity]=useState<'idle'|'reading'|'stopping'|'stopped'>('idle')
  const inflight=useRef<AbortController|undefined>(undefined)
  const host=useRef<HTMLDivElement>(null)
  const t=(a:string,b:string)=>locale==='he'?b:a
  const running=activity==='reading'||activity==='stopping'
  const stopping=activity==='stopping'
  const status=stopping?t('Stopping record preview…','תצוגת הרשומות נעצרת…'):
    activity==='stopped'?t('Record preview stopped.','תצוגת הרשומות נעצרה.'):message
  const {group,filters}=d.plan
  const byGroup=group.length>0&&filters.length+group.length<=16&&!group.some(k=>k.includes('('))
  function stopPreview(){
    const job=inflight.current
    if(!job||job.signal.aborted)return
    setActivity('stopping')
    job.abort()
  }
  useLayoutEffect(()=>{
    const panel=host.current?.closest<HTMLDetailsElement>('details.sdDataProof')
    // A quick close and reopen can coalesce the details toggle event.
    // Observe the open attribute so the hidden read is cancelled immediately.
    const observer=new MutationObserver(()=>{if(!panel?.open)stopPreview()})
    if(panel)observer.observe(panel,{attributes:true,attributeFilter:['open']})
    return ()=>{
      observer.disconnect()
      inflight.current?.abort()
      inflight.current=undefined
    }
  },[])
  async function inspect(){
    if(inflight.current)return
    const job=new AbortController()
    inflight.current=job
    show(undefined)
    setActivity('reading')
    notify(t('Reading records…','קריאת רשומות…'))
    const progress=(value:string)=>{
      if(inflight.current===job&&!job.signal.aborted)notify(value)
    }
    const extra=selected<0?[]:group.map((column,i)=>{
      const x=d.rows[selected][i]
      return {column,op:x===null?'is_null':'=',value:x??''}
    })
    try{
      const recovery=new DataRecovery(owner,sources,job.signal,progress,locale)
      const plan:DataReceipt['plan']={...d.plan,filters:[...filters,...extra],group:[],metrics:[],terms:'',format:'none',explain:false,
        sort:'',descending:false,limit:20}
      const rows=await recovery.job<DataReceipt>(owner,{op:'query',sources:sources.map(s=>s.id),versions:sources.map(s=>s.version),
        plan},job.signal,p=>progress(dataPhase(p,locale)))
      new DataVerifier(d.version,false).verify(rows,plan)
      job.signal.throwIfAborted()
      if(inflight.current!==job)return
      show(rows)
      notify('')
      setActivity('idle')
    }catch(e){
      if(inflight.current!==job)return
      notify(job.signal.aborted?'':dataError(e,locale))
      setActivity(job.signal.aborted?'stopped':'idle')
    }finally{if(inflight.current===job)inflight.current=undefined}
  }
  return <div className="sdSourceRows" ref={host}>
    <div>
      {byGroup&&<select disabled={running} aria-label={t('Group','קבוצה')} value={selected} onChange={e=>{
        choose(Number(e.target.value));show(undefined);notify('');setActivity('idle')
      }}>
        <option value={-1}>{t('All matching records','כל הרשומות התואמות')}</option>
        {d.rows.map((r,i)=><option key={i} value={i} disabled={r.slice(0,group.length).some(x=>x?.endsWith('…'))}>
          {r.slice(0,group.length).map(x=>x??'∅').join(' · ')}</option>)}
      </select>}
      <button type="button" aria-disabled={stopping||undefined} onClick={()=>{
        if(stopping)return
        if(running)stopPreview()
        else if(result)show(undefined)
        else void inspect()
      }}>
        {stopping?t('Stopping…','נעצרת…'):running?t('Cancel','ביטול'):result?t('Hide records','הסתרת רשומות'):t('Inspect records','הצגת רשומות')}
      </button>
    </div>
    {status&&<small role="status" aria-live="polite">{status}</small>}
    {result&&<>
      <small>{t('Matching records','רשומות תואמות')} · <bdi dir="ltr">{result.rows.length} / {result.matched}</bdi> · {t('Up to 12 fields','עד 12 עמודות')}</small>
      <ResultTable d={{columns:result.columns,rows:shownRows(result)}} locale={locale}/>
    </>}
  </div>
}

function Calculation({detail,locale}:{detail:DataStep|DataReceipt,locale:Locale}){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const {sql,sources,counts,inputRows}=detail
  const program='plan' in detail?detail.plan.program:detail.program
  const params='parameters' in detail&&detail.parameters.length?'\n'+JSON.stringify(detail.parameters):''
  const label=detail.columns.length?t('Query','שאילתה'):t('Retrieval','אחזור')
  function code(title:string,value:string){
    return <div className="sdDataCode">
      <div>{title}<CopyButton text={value} locale={locale} label={t('Copy ','העתקה של ')+title}/></div>
      <pre dir="ltr" tabIndex={0} aria-label={title}><code>{value}</code></pre>
    </div>
  }
  return <>
    {counts?.length?<div className="sdDataCounts">
      <strong>{t('Source rows','שורות במקורות')}</strong>
      <dl>{counts.map(({id,rows},i)=><div key={i}>
        <dt><code dir="ltr">{id}</code><bdi>{sources[i]}</bdi></dt><dd dir="ltr">{rows}</dd>
      </div>)}</dl>
    </div>:!!sources.length&&<p dir="auto">{sources.join(' · ')}</p>}
    {sql&&code(label,sql+params)}
    {program&&<>
      {programLabel(detail,locale)&&<small>{programLabel(detail,locale)}</small>}
      {inputRows!==undefined&&<small>{t('Input rows','שורות קלט')} · <bdi>{inputRows}</bdi></small>}
      {code('Python',program)}
    </>}
  </>
}

function Notes({warnings,locale}:{warnings:string[],locale:Locale}){
  return warnings.length?<ul className="sdDataNotes">{warnings.map((s,i)=>
    <li dir="auto" key={i} title={s}>{dataNotice(s,locale)}</li>)}</ul>:null
}

function Step({d,step,i,locale}:{d:DataReceipt,step:DataStep,i:number,locale:Locale}){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const [expanded,show]=useState(false)
  const id='Q'+(stepOffset(d)+i+1)
  // A list of separate counts has no concluding step.
  const final=!d.pdfFrequency&&i+1===d.investigation?.steps.length
  return <details className="sdDataStep" data-evidence={id} onToggle={e=>show(e.currentTarget.open)}>
    <summary>
      <ChevronDown size={15} aria-hidden/>
      <bdi className="sdDataIndex">{id}</bdi>
      <div>
        <bdi>{step.title||t('Calculation','חישוב')}</bdi>
        <small>
          {final&&<>{d.investigation?.stop?t('Latest result','תוצאה אחרונה'):t('Final result','תוצאה סופית')} · </>}
          {step.columns.length?<>{t('Rows shown','שורות מוצגות')} · <bdi dir="ltr">{step.rows.length} / {step.total}</bdi></>:
            <>{t('Passages indexed','קטעים באינדקס')} · <bdi>{step.total}</bdi></>}
          {step.approximate&&<> · {t('Estimate or rounded value','אומדן או ערך מעוגל')}</>}
          {step.limited&&<> · {t('Preview','תצוגה חלקית')}</>}
        </small>
      </div>
      <span>{step.cached?t('Saved','שמור'):<bdi>{duration(step.elapsedMs,locale)}</bdi>}</span>
    </summary>
    {expanded&&<>
      <Results d={d} locale={locale} step={step}/>
      {!!step.passageIds?.length&&<div className="sdDataChips" role="group" aria-label={t('Supporting passages','קטעים תומכים')}>
        {step.passageIds.map(n=>d.citations[n-1]&&<button type="button" className="sdDataIndex" key={n} dir="ltr"
          title={citationLocation(d.citations[n-1],locale)} aria-label={t('View source S','הצגת מקור S')+n+(d.citations[n-1].ocr?' OCR':'')}
          onClick={e=>reveal(e.currentTarget,'S'+n)}>S{n}{d.citations[n-1].ocr?' OCR':''}</button>)}
      </div>}
      <Notes warnings={step.warnings} locale={locale}/>
      <Calculation detail={step} locale={locale}/>
    </>}
  </details>
}

// Keep a long investigation cheap to reopen. The answer and the comparison
// can jump directly to any page, scoped to the receipt beside that answer.
const pageSize=50
function Steps({d,steps,locale}:{d:DataReceipt,steps:DataStep[],locale:Locale}){
  const offset=stepOffset(d)
  const t=(a:string,b:string)=>locale==='he'?b:a
  const host=useRef<HTMLDivElement>(null),pending=useRef(0)
  const [page,select]=useState(0)
  const pages=Math.ceil(steps.length/pageSize)
  const start=page<pages?page*pageSize:0
  const visible=steps.slice(start,start+pageSize)
  useLayoutEffect(()=>{
    const anchor=host.current
    if(!anchor||pages<2)return
    function jump(event:Event){
      const n=(event as CustomEvent<number>).detail
      const i=n-offset-1
      if(!Number.isSafeInteger(n)||i<0||i>=steps.length)return
      pending.current=n
      select(Math.floor(i/pageSize))
    }
    anchor.addEventListener('step-request',jump)
    return ()=>anchor.removeEventListener('step-request',jump)
  },[offset,steps.length,pages])
  useLayoutEffect(()=>{
    const n=pending.current
    pending.current=0
    if(n&&host.current)reveal(host.current,'Q'+n)
  },[page])
  const jump=t('Go to step','מעבר לשלב')
  return <>
    {steps.length>6&&<div className="sdComparisonTools sdDataStepIndex" ref={host}>
      {pages>1&&<select value={start/pageSize} aria-label={t('Step range','טווח שלבים')} dir="ltr"
        onChange={e=>select(Number(e.target.value))}>
        {Array.from({length:pages},(_,i)=><option key={i} value={i}>
          Q{offset+i*pageSize+1}–Q{offset+Math.min(steps.length,(i+1)*pageSize)}
        </option>)}
      </select>}
      <select value="" aria-label={jump} onChange={e=>{
        const select=e.currentTarget
        if(select.value)reveal(select,select.value)
      }}>
        <option value="">{jump}</option>
        {visible.map((step,i)=><option key={i} value={'Q'+(offset+start+i+1)}>Q{offset+start+i+1} · {step.title}</option>)}
      </select>
    </div>}
    {visible.map((step,i)=><Step key={start+i} d={d} step={step} i={start+i} locale={locale}/>)}
  </>
}

function Comparison({comparison:c,locale}:{comparison:DataComparison,locale:Locale}){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const [selected,choose]=useState(0)
  const index=c.groups[selected]?selected:0
  const {title,label,before,after,table,attribution}=comparisonGroup(c,index,locale)
  const source='Q'+c.step
  const group=t('Group','קבוצה')
  const caption=[title,label].filter(Boolean).join(' · ')
  const copied=()=>[copyDataRows({columns:[caption,source],rows:[]}),copyDataRows(table),
    attribution&&copyDataRows({columns:[attribution.title],rows:[]}),
    attribution&&copyDataRows(attribution),attribution?.note].filter(Boolean).join('\n')
  return <details className="sdComparison">
    <summary>
      <ChevronDown size={15} aria-hidden/><bdi>{title}</bdi>
      {c.groups.length>1&&<span>{t('Groups','קבוצות')} · {c.groups.length}</span>}
    </summary>
    <div className="sdComparisonTools">
      {c.groups.length>1?<select value={index} aria-label={t('Comparison group','קבוצה להשוואה')}
        onChange={e=>choose(Number(e.target.value))} title={label}>
        {c.groups.map((g,i)=><option key={i} value={i} dir="auto">{g.label||group+' '+(i+1)}</option>)}
      </select>:<bdi>{label}</bdi>}
      <button type="button" aria-label={t('View source step ','הצגת שלב המקור ')+source}
        onClick={e=>reveal(e.currentTarget,source)}>{t('Source','מקור')} <bdi className="sdDataIndex">{source}</bdi></button>
      <CopyButton label={t('Copy comparison','העתקת ההשוואה')} locale={locale} text={copied}/>
    </div>
    <div role="region" aria-label={caption} className="sdDataTable" tabIndex={0} key={index}>
      <table>
        <thead><tr>
          <th scope="col">{table.columns[0]}</th>
          <th scope="col">{before}<bdi>{c.before}</bdi></th>
          <th scope="col">{after}<bdi>{c.after}</bdi></th>
          <th scope="col">{table.columns[3]}</th>
        </tr></thead>
        <tbody>{table.rows.map(([field,from,to,delta],i)=><tr key={i}>
          <th scope="row"><bdi>{field}</bdi></th>
          <td dir="ltr">{from}</td><td dir="ltr">{to}</td><td dir="ltr">{delta}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {attribution&&<div className="sdAttribution">
      <strong><bdi>{attribution.title}</bdi></strong>
      <dl>{attribution.rows.map(([factor,formula,effect],i)=><div key={i}>
        <dt><bdi>{factor}</bdi><code dir="ltr">{formula}</code></dt>
        <dd dir="ltr">{effect}</dd>
      </div>)}</dl>
      <small>{attribution.note}</small>
    </div>}
  </details>
}

function coverageCounts(locale:Locale){
  return (n:number,total?:number)=><bdi dir="ltr">{dataCount(n,locale)}{total!==undefined&&' / '+dataCount(total,locale)}</bdi>
}

function isDocumentSummary(d:DataReceipt){
  return !!d.collectionOverview||d.plan.kind==='summary'||d.plan.kind==='search'&&d.plan.terms?.trim()===''
}

// The index, the matching documents and the excerpts can all have different
// sizes. A complete count can still be accompanied by only a few examples.
function DocumentCoverage({d,locale}:{d:DataReceipt,locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const {coverage:c,documentStats:stats}=d
  const publication=d.verification?.publication
  const status=publication?.version===1?publication.status:undefined
  const summary=isDocumentSummary(d)
  const searchable=stats?.readable??d.frequency?.readable??(summary?c?.matchedDocuments:undefined)
  const total=stats?.files??c?.documents
  const count=coverageCounts(locale)
  if(d.collectionOverview){
    const o=d.collectionOverview
    return <small className="sdDocumentCoverage">
      {!d.complete&&<strong>{t('Partial coverage','כיסוי חלקי')}</strong>}
      <span>{t('Structured files inspected','קבצים מובנים שנבדקו')} · {count(o.inspectedTableFiles,o.tableFiles)}</span>
      <span>{t('Tables with exact row counts','טבלאות עם ספירת שורות מדויקת')} · {count(d.rows.length,o.tables)}</span>
      <span>{t('Document files selected for reading','קובצי מסמכים שנבחרו לקריאה')} · {count(o.selectedDocuments,o.documents)}</span>
      <span>{t('Document files with readable text','קובצי מסמכים עם טקסט קריא')} · {count(o.readableDocuments,o.selectedDocuments)}</span>
      {c&&<span>{t('Document files with excerpts','קובצי מסמכים שמהם מוצגים קטעים')} · {count(c.representedDocuments,o.documents)}</span>}
    </small>
  }
  // An investigation combines excerpts across steps. Any coverage totals
  // on that receipt belong only to the final operation.
  if(d.investigation||total===undefined)return d.limited?
    <small>{t('Showing a selection of the results.','מוצג חלק מהתוצאות.')}</small>:null
  return <small className="sdDocumentCoverage">
    {status==='withheld'&&<strong>{t('Publication comparison withheld','אין די ראיות להשוואת מועדי הפרסום')}</strong>}
    {status==='verified'&&<span>{t('Publication evidence checked','הראיות למועדי הפרסום נבדקו')}</span>}
    {status==='reused'&&<span>{t('Saved publication evidence rechecked','הראיות השמורות למועדי הפרסום נבדקו שוב')}</span>}
    {d.complete===false&&<strong>{t('Partial coverage','כיסוי חלקי')}</strong>}
    {searchable===undefined?<span>{t('Documents in scope','מסמכים שנבחרו')} · {count(total)}</span>:
      <span>{t('Searchable documents','מסמכים זמינים לחיפוש')} · {count(searchable,total)}</span>}
    {c&&!summary&&<span>{d.frequency||d.overlap?t('Documents with any phrase','מסמכים עם לפחות ביטוי אחד'):
      t('Matching documents','מסמכים תואמים')} · {count(c.matchedDocuments)}</span>}
    {c&&c.matchedDocuments>0&&<span>{t('Documents with excerpts','מסמכים שמהם מוצגים קטעים')} · {count(c.representedDocuments,c.matchedDocuments)}</span>}
    {summary&&c&&c.representedSections<c.sections&&<span>{t('Sections with excerpts','חלקים שמהם מוצגים קטעים')} · {count(c.representedSections,c.sections)}</span>}
    {d.limited&&<span>{c?t('Selected excerpts only','מוצגים קטעים נבחרים בלבד'):
      stats&&d.columns[0]==='ID'?<>{t('Rows shown','שורות מוצגות')} · {count(d.rows.length,stats.readable)}</>:
      t('Showing a selection of the results.','מוצג חלק מהתוצאות.')}</span>}
  </small>
}

function Verification({d,locale}:{d:DataReceipt,locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const {verification:v,recovery:r,coverage:c}=d
  if(!v&&!r&&!c&&d.indexedFiles===undefined)return null
  const count=coverageCounts(locale)
  return <div className="sdDataChecks">
    {c&&<small>{d.investigation&&<>{t('Final step','השלב האחרון')} · {t('Documents represented','מסמכים מיוצגים')} · {count(c.representedDocuments,c.documents)} · </>}
      {t('Sections represented','חלקים מיוצגים')} · {count(c.representedSections,c.sections)}
      {!!d.ocrDocuments&&<> · {t('Documents read with OCR','מסמכים שעברו זיהוי תווים (OCR)')} · {count(d.ocrDocuments)}</>}
      {' · '}{isDocumentSummary(d)?<>{t('Indexed passages','קטעים באינדקס')} · {count(c.passages)}</>:
        <>{t('Matching passages','קטעים תואמים')} · {count(c.matchedPassages,c.passages)}</>}</small>}
    {v&&!v.composition&&<small>{d.decision?t('Operations checked','פעולות שנבדקו'):t('Result sets checked','תוצאות שנבדקו')} · {v.operations}
      {v.identities>0&&<> · {t('Count reconciliations','התאמות ספירה')} · {v.identities}</>}</small>}
    {v?.composition&&<small>{t('Two earlier verified calculations were combined after rechecking access and the source version.',
      'שני חישובים קודמים שאומתו שולבו לאחר בדיקה חוזרת של ההרשאות וגרסת המקור.')}</small>}
    {v?.statistics?.rows===d.rows.length&&<small>{t('Statistical results and sample counts checked','התוצאות הסטטיסטיות וגדלי המדגמים נבדקו')} · {count(d.rows.length)}</small>}
    {v?.schemaReused&&<small>{t('Reused the saved schema after checking the source versions.',
      'מבנה הנתונים השמור שימש שוב לאחר בדיקת גרסאות המקורות.')}</small>}
    {d.indexedFiles!==undefined&&<small>{t('Newly indexed documents','מסמכים שנוספו לאינדקס')} · <bdi>{dataCount(d.indexedFiles,locale)}</bdi>
      {d.indexBytes!==undefined&&<> · {t('Index size','גודל האינדקס')} · <bdi>{dataSize(d.indexBytes,locale,true)}</bdi></>}
      {!!d.indexedFiles&&!!d.indexCheckpoint&&<> · {t('Documents per checkpoint','מסמכים בין נקודות שמירה')} · {d.indexCheckpoint}</>}
      {!!d.ingestMs&&<> · {t('Indexing time','משך יצירת האינדקס')} · <bdi>{duration(d.ingestMs,locale)}</bdi></>}</small>}
    {d.frequency&&!d.cached&&<small>{t('Index readers used','מספר התהליכונים שקראו מהאינדקס')} · {d.frequency.readers}</small>}
    {d.executionBudget&&!d.cached&&<small>{t('Worker thread limit','מגבלת תהליכונים')} · {d.executionBudget.threads}
      {d.executionBudget.constrained&&t(' (reduced by the system)',' (המערכת הפחיתה את המגבלה)')}</small>}
    {d.decision?.binding&&<small>{d.decision.binding==='direct'?
      t('Quantities and rates read directly from the sources.','הכמויות והתעריפים נקראו ישירות מהמקורות.'):
      d.decision.binding==='reused'?t('Saved terms rechecked against the sources.','התנאים השמורים נבדקו מחדש מול המקורות.'):
      t('Terms extracted by the local model and checked against the sources.','התנאים שחולצו במודל המקומי נבדקו מול המקורות.')}</small>}
    {r&&<small>{t('Automatic retries','ניסיונות חוזרים אוטומטיים')} · {r.retries} · {t('Waited','זמן המתנה')} · <bdi>{duration(r.waitedMs,locale)}</bdi></small>}
    {v?.searchRetry&&<>
      <small>{t('Initial search','חיפוש ראשוני')} · <bdi>{v.searchRetry.initial.terms}</bdi> · {t('Matches','התאמות')} · <bdi>{v.searchRetry.initial.matched}</bdi></small>
      {v.searchRetry.alternate?<small>{t('Alternate search','חיפוש חלופי')} · <bdi>{v.searchRetry.alternate.terms}</bdi> · {t('Matches','התאמות')} · <bdi>{v.searchRetry.alternate.matched}</bdi>
        {!v.searchRetry.alternate.complete&&<> · {t('Partial coverage','כיסוי חלקי')}</>}</small>:
        <small>{t('No distinct alternate search completed.','לא הושלם חיפוש חלופי נפרד.')}</small>}
    </>}
    {v?.review&&<>
      <small>{t('Findings with evidence','ממצאים עם סימוכין')} · {v.review.accepted} · {t('Rejected','נדחו')} · {v.review.rejected}</small>
      {v.review.bindings.map((b,i)=><small key={i}>
        {t('Finding','ממצא')} {b.claim} · {b.step&&<bdi>Q{b.step} · </bdi>}
        {b.kind==='passage'?<bdi>S{b.passage}</bdi>:b.kind==='limitation'?t('Evidence limit','מגבלת ראיות'):
          <>{t('Row','שורה')} {b.row} · {t('Column','עמודה')} {b.column}</>}
      </small>)}
    </>}
  </div>
}

function SourceExcerpts({d,locale,owner,sources}:Inspection){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const groups=new Map<string,number[]>()
  d.citations.forEach((s,i)=>{
    const key=JSON.stringify([s.id,s.name])
    const group=groups.get(key)
    if(group)group.push(i)
    else groups.set(key,[i])
  })
  const count=(n:number)=>dataCount(n,locale)+' '+t(n===1?'excerpt':'excerpts',n===1?'קטע':'קטעים')
  function excerpt(i:number,showName:boolean){
    const s=d.citations[i],ref='S'+(i+1),location=citationLocation(s,locale)
    return <details key={i} data-evidence={ref}>
      <summary aria-label={ref+' · '+s.name+' · '+location}>
        <ChevronDown size={15} aria-hidden/><bdi className="sdDataIndex">{ref}</bdi>
        <div>{showName&&<><bdi dir="auto">{s.name}</bdi> · </>}<bdi title={s.location}>{location}</bdi></div>
      </summary>
      <p dir="auto">{s.text}</p>
      <OriginalSource owner={owner} sources={sources} version={d.version} source={s} locale={locale}/>
    </details>
  }
  const title=t('Saved source excerpts','קטעי המקור השמורים')
  return <>
    <header className="sdDataPassageHeading">
      <strong>{title}</strong><small>{count(d.citations.length)} · {dataCount(groups.size,locale)} {t(groups.size===1?'source':'sources',groups.size===1?'מקור':'מקורות')}</small>
    </header>
    <div className="sdDataPassages" role="group" aria-label={title}>
      {[...groups].map(([key,indices])=>indices.length===1?excerpt(indices[0],true):
        <details className="sdDataDocument" key={key}>
          <summary><ChevronDown size={15} aria-hidden/><bdi dir="auto">{d.citations[indices[0]].name}</bdi>
            <span>{count(indices.length)}</span></summary>
          <div className="sdDataDocumentPassages">{indices.map(i=>excerpt(i,false))}</div>
        </details>)}
    </div>
  </>
}

export const DataView=memo(function DataView({d,locale,owner,sources}:Inspection){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const foreignMoney=verifiedForeignReconciliation(d)
  const foreign=verifiedForeignKeys(d)
  const projective=verifiedProjective(d,owner)
  const fractional=verifiedFractionalLaw(d,owner)
  const composed=verifiedLawComposition(d,owner)
  const warning=foreignEvidenceWarning(d,locale)??projectiveWarning(d,locale,owner)??fractionalLawWarning(d,locale,owner)??lawCompositionWarning(d,locale,owner)??sourceLawWarning(d,locale,owner)??rulesWarning(d,locale,owner)
  if(warning)return <section className="sdDataResult" aria-label={t('Analysis results','תוצאות הניתוח')}>
    <small>{warning}</small>
  </section>
  const rules=verifiedRules(d,owner)
  if(rules)return <RulesPanel d={d} p={rules} locale={locale}/>
  const sourceLaw=verifiedSourceLaw(d,owner),crossSource=verifiedCrossSourceLaw(d,owner)
  if(sourceLaw||crossSource){
    const table=crossSource&&crossSourceTable(crossSource.proof,locale)
    const operands=crossSource?crossSource.proof.operands.map((o,i)=>({receipt:o.receipt,source:i===0?crossSource.first.binding:crossSource.second.binding})):
      [{receipt:sourceLaw!.proof.receipt,source:sourceLaw!.binding}]
    return <section className="sdDataResult" aria-label={crossSource?t('Verified cross-source calculation','חישוב מאומת משני מקורות'):
      t('Verified source relationship','קשר מאומת במקור')}>
      {crossSource&&table&&!!table.rows.length&&<>
        <header><strong>{t('Conditional evaluations with the stated conversion','חישובים מותנים לפי ההמרה שהוגדרה')}</strong>
          <CopyButton label={t('Copy conditional evaluations','העתקת החישובים המותנים')} locale={locale}
            text={()=>copyDataRows({...table,rows:table.rows.map((row,i)=>row.map(value=>value??crossSourcePole(crossSource.proof,i,locale)))})}/>
        </header>
        <ResultTable d={table} locale={locale} fractions undefinedLabel={i=>crossSourcePole(crossSource.proof,i,locale)}/>
      </>}
      {operands.map(({receipt,source})=><details className="sdDataProof" key={source.id}>
        <summary><ChevronDown size={15} aria-hidden/>{t('Full source proof','אימות מלא במקור')} · <bdi dir="auto">{source.name}</bdi></summary>
        <Verification d={receipt} locale={locale}/>
        <Steps steps={receipt.investigation!.steps} d={receipt} locale={locale}/>
        <small>{t('Source version','גרסת מקור')} · <bdi dir="ltr" title={source.version}>{source.version.slice(0,12)}</bdi></small>
      </details>)}
      <Notes warnings={d.warnings} locale={locale}/>
    </section>
  }
  if(composed){
    const {proof:p,first,second}=composed,table=compositionTable(p,locale)
    const copy=()=>copyDataRows({...table,rows:table.rows.map((row,i)=>row.map(value=>value??compositionPole(p,i,locale)))})
    return <section className="sdDataResult" aria-label={t('Verified two-stage calculation','חישוב מאומת בשני שלבים')}>
      <header><strong>{t('Verified two-stage calculation','חישוב מאומת בשני שלבים')}</strong>
        {!!table.rows.length&&<CopyButton label={t('Copy conditional evaluations','העתקת החישובים המותנים')} locale={locale} text={copy}/>}
      </header>
      <small>{t('Hypothetical inputs, evaluated sequentially under the two verified source relationships.',
        'ערכי קלט היפותטיים, שחושבו בשני שלבים לפי שני הקשרים שאומתו במקור.')}</small>
      {!!table.rows.length&&<ResultTable d={table} locale={locale} fractions undefinedLabel={i=>compositionPole(p,i,locale)}/>}
      <details className="sdDataProof">
        <summary><ChevronDown size={15} aria-hidden/>{t('Two independent source proofs','שתי בדיקות מקור עצמאיות')}</summary>
        {[first,second].map((law,i)=>{
          const operand=p.operands[i].receipt,steps=operand.investigation!.steps
          return <details className="sdDataProof" key={p.operands[i].turn}>
            <summary><ChevronDown size={15} aria-hidden/>{i===0?t('First relationship','הקשר הראשון'):t('Second relationship','הקשר השני')} · <bdi>{law.input} → {law.output}</bdi></summary>
            <small>{t('Verified source rows','שורות מקור שאומתו')} · <bdi dir="ltr">{law.population}</bdi> · {t('Distinct inputs','ערכי קלט שונים')} · <bdi dir="ltr">{law.distinctInputs}</bdi></small>
            <Verification d={operand} locale={locale}/>
            <Steps steps={steps} d={operand} locale={locale}/>
          </details>
        })}
        <small>{t('Source version','גרסת מקור')} · <bdi dir="ltr" title={d.version}>{d.version.slice(0,12)}</bdi></small>
      </details>
      <Notes warnings={d.warnings} locale={locale}/>
    </section>
  }
  const moneySummary=foreignMoney?{columns:[t('Measure','מדד'),t('Value','ערך')],rows:[
    [t('Child rows matched','שורות ילד מותאמות'),foreignMoney.childRows],[t('Unmatched child rows','שורות ילד ללא התאמה'),'0'],
    [t('All parent keys','כל מפתחות האב'),foreignMoney.joined],[t('Parent keys with child rows','מפתחות אב עם שורות ילד'),foreignMoney.used],
    [t('Unused parent keys','מפתחות אב ללא ילד'),foreignMoney.unused],[t('Child amount','סכום ילד'),foreignMoney.actual],
    [t('Parent expected amount','סכום אב צפוי'),foreignMoney.expected],[t('Unused parent expected amount','סכום אב צפוי ללא שורות ילד'),foreignMoney.unusedExpected],
    [t('Difference (child minus parent)','הפרש (ילד פחות אב)'),foreignMoney.difference],[t('Total absolute difference','סכום הפרשים מוחלטים'),foreignMoney.absolute],
    [t('Child excess','עודף ילד'),foreignMoney.childExcess],[t('Parent excess','עודף אב'),foreignMoney.parentExcess],
    [t('Equal parent amounts','סכומי אב שווים'),foreignMoney.equal],[t('Different parent amounts','סכומי אב שונים'),foreignMoney.different]]}:undefined
  const moneyDetails=foreignMoney?{columns:[t('Parent key','מפתח אב'),t('Child rows','שורות ילד'),t('Child amount','סכום ילד'),
    t('Parent expected amount','סכום אב צפוי'),t('Difference','הפרש')],rows:foreignMoney.detail}:undefined
  const affine=d.verification?.affine??d.verification?.polynomial??projective
  const evaluations=projective?projectiveTable(projective,locale):fractional?fractionalLawTable(fractional,locale):undefined
  const evaluationCopy=()=>evaluations&&copyDataRows({...evaluations,rows:evaluations.rows.map(row=>row.map(v=>v??projectivePole(locale)))})||''
  const relation=d.verification?.relation
  const foreignTable=foreign?{columns:[t('Child table','טבלת ילד'),t('Child key','מפתח ילד'),t('Parent table','טבלת אב'),
    t('Parent key','מפתח אב'),t('Matched child rows','שורות ילד מותאמות'),t('Distinct child keys','מפתחות ילד שונים'),
    t('Unique parent keys','מפתחות אב יחידים'),t('Unused parent keys','מפתחות אב ללא ילד')],
    rows:foreign.matches.map(match=>[match.child.name,match.childField.key,match.parent.name,match.parentField.key,
      match.matched,match.childField.distinct,match.parent.rows,match.unusedParentKeys])}:undefined
  const keyLabel=(side:import('./dataKeyDiscovery').RelationSide)=>side.second?side.key+' + '+side.second.key:side.key
  const keyTable=relation&&!relation.reconciliation?{columns:[t('First table','טבלה ראשונה'),t('First key','מפתח ראשון'),t('Second table','טבלה שנייה'),t('Second key','מפתח שני'),t('Matching rows','שורות מותאמות')],
    rows:[[relation.left.name,keyLabel(relation.left),relation.right.name,keyLabel(relation.right),relation.population]]}:undefined
  const relationshipTable=foreignTable??keyTable
  if(affine?.reused)return <section className="sdDataResult" aria-label={t('Conditional evaluations','חישובים מותנים')}>
    <header><strong>{t('Conditional evaluations','חישובים מותנים')}</strong>
      <CopyButton label={t('Copy conditional evaluations','העתקת החישובים המותנים')} locale={locale} text={evaluations?evaluationCopy:()=>copyDataRows(d)}/>
    </header>
    <small>{t('Calculated values under the verified relationship. These are hypothetical inputs and outputs.',
      'ערכים שחושבו לפי הקשר שאומת. ערכי הקלט והפלט היפותטיים.')}</small>
    <ResultTable d={evaluations??d} locale={locale} fractions undefinedLabel={projective?projectivePole(locale):undefined}/>
    <details className="sdDataProof">
      <summary><ChevronDown size={15} aria-hidden/>{t('Previously verified relationship','קשר שאומת קודם')}</summary>
      <div className="sdDataCounts"><strong>{t('Acquisition evidence','ראיות הלמידה')}</strong><dl>
        <div><dt>{t('Verified source rows','שורות מקור שאומתו')} · <bdi>{d.sources[0]}</bdi></dt>
          <dd dir="ltr">{affine.population}</dd></div>
        <div><dt>{t('Distinct input values','ערכי קלט שונים')}</dt><dd dir="ltr">{affine.distinctInputs}</dd></div>
        {'degree' in affine&&<div><dt>{t('Discovered polynomial degree','מעלת הפולינום שנלמד')}</dt><dd dir="ltr">{affine.degree}</dd></div>}
        {projective&&<div><dt>{t('Acquired mathematical family','משפחת הקשרים שנלמדה')}</dt><dd>{t('Exact linear-fractional relationship','קשר ליניארי־שברי מדויק')}</dd></div>}
      </dl></div>
      <small>{t('Source version rechecked','גרסת המקור נבדקה שוב')} · <bdi dir="ltr" title={d.version}>{d.version.slice(0,12)}</bdi></small>
    </details>
  </section>
  const steps=d.investigation?.steps??[]
  const offset=stepOffset(d),remaining=d.investigation?.remaining
  const range=offset?'Q'+(offset+1)+'–Q'+(offset+steps.length):steps.length
  const label=steps.length?t('Investigation steps','שלבי הבדיקה')+' · '+range:
    t('Calculation and sources','חישוב ומקורות')
  const proof=<details className="sdDataProof">
    <summary><ChevronDown size={15} aria-hidden/>{d.decision?t('Calculation details','פרטי החישוב'):label}
      <span>{d.verification?.composition?t('Calculated from earlier results','חושב מתוצאות קודמות'):
        d.cached?t('Saved result','תוצאה שמורה'):<bdi>{duration(d.elapsedMs,locale)}</bdi>}</span>
    </summary>
    {d.decision&&<small>{t('Files in scope','קבצים שנכללו בבדיקה')} · {d.decision.files} · {t('Citations','הפניות')} · {d.citations.length}</small>}
    <Verification d={d} locale={locale}/>
    {affine&&<small>{t('Exact relationship checked on every source row','הקשר המדויק אומת בכל שורות המקור')} · <bdi>{affine.population}</bdi></small>}
    {affine&&'degree' in affine&&<small>{t('Discovered polynomial degree','מעלת הפולינום שנלמד')} · <bdi>{affine.degree}</bdi></small>}
    {projective&&<small>{t('All source denominators were nonzero. Exact cross-multiplication verified every source row.',
      'כל המכנים בשורות המקור היו שונים מאפס. כפל בהצלבה מדויק אומת בכל שורות המקור.')}</small>}
    {foreign&&<div className="sdDataCounts">
      <strong>{t('Complete foreign-key containment evidence','ראיות מלאות להכלת מפתחות זרים')}</strong>
      <dl>
        {foreign.tables.map(table=><div key={table.table}><dt><bdi>{table.name}</bdi></dt>
          <dd><bdi dir="ltr">{table.rows}</bdi> · {t('source rows','שורות מקור')} · <bdi>{table.fields.length}/{table.columns}</bdi> {t('supported columns','עמודות נתמכות')}</dd></div>)}
        <div><dt>{t('Candidate directions checked','כיווני התאמה שנבדקו')}</dt><dd dir="ltr">{foreign.candidates}</dd></div>
        <div><dt>{t('Observed complete matches','התאמות מלאות שנצפו')}</dt><dd dir="ltr">{foreign.matches.length}</dd></div>
      </dl>
      <small>{t('Complete exact child-key inclusion and unique parent keys in these source versions. Confirm the intended business relationship before use.',
        'הכלה מדויקת ומלאה של מפתחות ילד ומפתחות אב יחידים בגרסאות מקור אלה. יש לאשר את הקשר העסקי המבוקש לפני השימוש.')}</small>
    </div>}
    {relation&&<div className="sdDataCounts">
      <strong>{relation.reused?t('Previously verified key correspondence','התאמת מפתחות שאומתה קודם'):t('Discovered key correspondence','התאמת מפתחות שנלמדה')}</strong>
      <dl>
        <div><dt><bdi>{relation.left.name}</bdi></dt><dd><bdi>{keyLabel(relation.left)}</bdi></dd></div>
        <div><dt><bdi>{relation.right.name}</bdi></dt><dd><bdi>{keyLabel(relation.right)}</bdi></dd></div>
        {relation.transform&&<div><dt>{t('Exact identifier transformation','התמרת מזהים מדויקת')}</dt><dd dir="ltr">{relation.transform[2]} × y = {relation.transform[0]} × x + ({relation.transform[1]})</dd></div>}
        <div><dt>{t('Verified rows in each table','שורות שאומתו בכל טבלה')}</dt><dd dir="ltr">{relation.population}</dd></div>
        <div><dt>{t('Candidate pairs checked','זוגות מועמדים שנבדקו')}</dt><dd dir="ltr">{relation.candidates}</dd></div>
        {!!relation.squaredPruned&&<div><dt>{t('Excluded by exact squared distances','נפסלו לפי מרחקים ריבועיים מדויקים')}</dt><dd dir="ltr">{relation.squaredPruned}</dd></div>}
        <div><dt>{t('Supported columns examined','עמודות נתמכות שנבדקו')}</dt><dd dir="ltr">{relation.left.eligible}/{relation.left.columns} · {relation.right.eligible}/{relation.right.columns}</dd></div>
        {relation.reconciliation&&<>
          {relation.reconciliation.learnedFieldsFrom&&<div><dt>{t('Reused financial field instructions','הוראות לעמודות כספיות שנעשה בהן שימוש חוזר')}</dt><dd>{t('Previously verified in this conversation','אומתו בעבר בשיחה זו')}</dd></div>}
          {relation.reconciliation.usedEquivalentFields&&<div><dt>{t('Authorized equivalent field names','שמות עמודות שקולים שאושרו')}</dt><dd>{t('Equality witnessed in the earlier sources','השוויון נצפה במקורות הקודמים')}</dd></div>}
          {relation.reconciliation.fieldEquivalences&&[relation.reconciliation.fieldEquivalences.amounts,relation.reconciliation.fieldEquivalences.currencies]
            .flatMap((groups,role)=>groups.map((fields,side)=>({fields,role,side})))
            .filter(({fields})=>fields.length>1).map(({fields,role,side})=><div key={`equiv-${role}-${side}`}><dt>{t('Exact observed field equality','שוויון עמודות מדויק שנצפה')} · <bdi>{side===0?relation.left.name:relation.right.name}</bdi></dt><dd><bdi>{fields.join(' = ')}</bdi></dd></div>)}
          {relation.reconciliation.revalidatedFieldEquivalences&&[relation.reconciliation.revalidatedFieldEquivalences.amounts,relation.reconciliation.revalidatedFieldEquivalences.currencies]
            .flatMap((groups,role)=>groups.map((fields,side)=>({fields,role,side})))
            .filter(({fields})=>fields.length>1).map(({fields,role,side})=><div key={`current-equiv-${role}-${side}`}><dt>{t('Current authorized alternatives verified equal','חלופות מורשות שאומתו כשוות במקור הנוכחי')} · <bdi>{side===0?relation.left.name:relation.right.name}</bdi></dt><dd><bdi>{fields.join(' = ')}</bdi></dd></div>)}
          {relation.reconciliation.reusedFieldEqualities?.map(v=><div key={JSON.stringify([v.side,v.field,v.candidate])}><dt>{t('Retained equality in this source version','שוויון שנשמר בגרסת מקור זו')} · <bdi>{v.side===0?relation.left.name:relation.right.name}</bdi></dt><dd><bdi>{v.field} = {v.candidate}</bdi></dd></div>)}
          {relation.reconciliation.reusedTotals?.map(v=><div key={v.side}><dt>{t('Previously verified source total','סכום מקור שאומת קודם')} · <bdi>{v.side===0?relation.left.name:relation.right.name}</bdi></dt><dd dir="ltr">{v.total}{v.fromFields&&<> · <bdi>{v.fromFields.amount} · {v.fromFields.currencyField}</bdi></>}</dd></div>)}
          <div><dt>{t('Minor units','יחידות משנה')}</dt><dd dir="ltr">{relation.reconciliation.currency}</dd></div>
          <div><dt><bdi>{relation.left.name}</bdi></dt><dd><bdi>{relation.reconciliation.leftAmount} · {relation.reconciliation.leftCurrency}</bdi></dd></div>
          <div><dt><bdi>{relation.right.name}</bdi></dt><dd><bdi>{relation.reconciliation.rightAmount} · {relation.reconciliation.rightCurrency}</bdi></dd></div>
        </>}
      </dl>
      <small>{relation.reconciliation?t('Both totals and every matched pair were independently checked.','שני הסכומים וכל זוג שורות מותאמות אומתו באופן עצמאי.'):
        relation.transform?t('Exact observed domain equality after the identifier transformation; confirm business meaning before use.','שוויון מדויק של תחומי הערכים לאחר התמרת המזהים; יש לאשר את משמעותם העסקית לפני השימוש.'):
        t('Exact observed domain equality; confirm business meaning before use.','שוויון מדויק של תחומי הערכים שנצפו; יש לאשר את משמעותם העסקית לפני השימוש.')}</small>
    </div>}
    {d.verification?.composition&&<div className="sdDataCounts">
      <strong>{t('Verified operands','נתונים שאומתו לחישוב')}</strong>
      <dl>
        <div><dt>{t('Sum','סכום')} · <bdi>{d.verification.composition.field}</bdi></dt>
          <dd dir="ltr">{d.verification.composition.sum.value}</dd></div>
        <div><dt>{t('Non-null count','מספר הערכים הקיימים')}</dt>
          <dd dir="ltr">{d.verification.composition.count.value}</dd></div>
        <div><dt>{t('Total source rows','מספר השורות במקור')} · <bdi>{d.sources[0]}</bdi></dt>
          <dd dir="ltr">{d.verification.composition.population}</dd></div>
      </dl>
    </div>}
    {d.frequency?.byMatches&&d.frequency.counts.length>1&&<ResultTable locale={locale} d={{
      columns:[t('Indexed phrase','ביטוי באינדקס'),t('Alone','לבד'),t('With other phrases','עם ביטויים נוספים')],
      rows:d.frequency.byMatches.map(([only],i)=>[d.parameters[i],String(only),String(d.frequency!.counts[i]-only)])
    }}/>}
    {steps.length?<Steps steps={steps} d={d} locale={locale}/>:!d.decision&&!d.verification?.composition&&
      <Calculation detail={d} locale={locale}/>}
    <small>{t('Source version','גרסת מקור')} · <bdi dir="ltr" title={d.version}>{d.version.split(':').map(v=>v.slice(0,12)).join(' · ')}</bdi></small>
    {owner&&sources.length>0&&d.plan.kind==='query'&&!!d.plan.metrics.length&&!sources.some(s=>s.live)&&
      sources.map(s=>s.version).join(':')===d.version&&
      <SourceRows key={owner+sources.map(s=>s.id).join()} owner={owner} sources={sources} d={d} locale={locale}/>}
  </details>
  if(d.decision&&d.citations.length)return <>
    <DecisionView d={d} locale={locale} owner={owner} sources={sources}/>
    <div className="sdDataResult sdDecisionDetails"><Notes warnings={d.warnings} locale={locale}/>{proof}</div>
  </>
  return <section className="sdDataResult"  aria-label={t('Analysis results','תוצאות הניתוח')}>
    {foreignMoney&&moneySummary&&moneyDetails?<>
      <header><strong>{t('Complete grouped reconciliation','התאמה כספית מקובצת מלאה')} · <bdi>{foreignMoney.proof.currency}</bdi></strong>
        <CopyButton label={t('Copy reconciliation summary','העתקת סיכום ההתאמה')} locale={locale} text={()=>copyDataRows(moneySummary)}/>
      </header>
      <small><bdi>{foreignMoney.proof.child.name} · {foreignMoney.proof.child.key} → {foreignMoney.proof.parent.name} · {foreignMoney.proof.parent.key}</bdi> · {t('All amounts in minor units','כל הסכומים ביחידות משנה')}</small>
      <ResultTable d={moneySummary} locale={locale}/>
      <small>{t('Every parent is included; unused parents have a child contribution of zero.','כל מפתחות האב נכללו; למפתחות אב ללא ילד סכום ילד של אפס.')}</small>
      {moneyDetails.rows.length>0?<>
        <header><strong>{t(`Detail: ${moneyDetails.rows.length} of ${foreignMoney.detailCount} mismatched or unused parent keys`,
          `פירוט: ${moneyDetails.rows.length} מתוך ${foreignMoney.detailCount} מפתחות אב עם הפרש או ללא ילד`)}</strong>
          <CopyButton label={t('Copy displayed detail','העתקת הפירוט המוצג')} locale={locale} text={()=>copyDataRows(moneyDetails)}/>
        </header>
        <ResultTable d={moneyDetails} locale={locale}/>
      </>:<small>{t('No difference or unused parent keys.','אין הפרשים או מפתחות אב ללא ילד.')}</small>}
    </>:relationshipTable?<>
      <header><strong>{foreign?t('Observed foreign-key matches','התאמות מפתחות זרים שנצפו'):t('Discovered key correspondence','התאמת מפתחות שנלמדה')}</strong>
        {!!relationshipTable.rows.length&&<CopyButton label={t('Copy results','העתקת התוצאות')} locale={locale} text={()=>copyDataRows(relationshipTable)}/>}
      </header>
      {relationshipTable.rows.length?<ResultTable locale={locale} d={relationshipTable}/>:
        <small>{t('No complete candidate match','לא נמצאה התאמה מלאה בין המועמדים')}</small>}
    </>:evaluations?<>
      <header><strong>{projective?t('Exact linear-fractional relationship','קשר ליניארי־שברי מדויק'):t('Conditional evaluations','חישובים מותנים')}</strong>
        {!!evaluations.rows.length&&<CopyButton label={t('Copy conditional evaluations','העתקת החישובים המותנים')} locale={locale} text={evaluationCopy}/>}
      </header>
      {!!evaluations.rows.length&&<ResultTable d={evaluations} locale={locale} fractions undefinedLabel={projective?projectivePole(locale):undefined}/>}
    </>:<Results d={d} locale={locale}/>}
    <DocumentCoverage d={d} locale={locale}/>
    <Notes warnings={d.warnings} locale={locale}/>
    {d.investigation?.stop&&!d.warnings.includes(d.investigation.stop)&&<Notes warnings={[d.investigation.stop]} locale={locale}/>}
    {!!remaining&&<small>{t('Checks remaining','בדיקות שנותרו')} · <bdi>{remaining}</bdi></small>}
    {d.comparison&&d.comparison.groups.length>0&&steps[d.comparison.step-offset-1]&&
      <Comparison comparison={d.comparison} locale={locale}/>}
    {!!d.citations.length&&<SourceExcerpts d={d} locale={locale} owner={owner} sources={sources}/>}
    {proof}
  </section>
})
