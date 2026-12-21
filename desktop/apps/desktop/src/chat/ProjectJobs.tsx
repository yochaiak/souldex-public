import {useCallback,useEffect,useRef,useState} from 'react'
import {Clock3,RefreshCw} from 'lucide-react'
import type {CheckResult,Controller,Locale,Version} from './kinds'
import {digest,studio} from './tools'
import {activeBackground,activeBackgroundReport,backgroundVersion,type BackgroundReport} from './projectBackground'
import {messagesFor} from './projectRun'
import './projectJobs.css'

type Output={format:'pdf',language:Locale,document:string,state:string,reason:string,finished:number,receipt?:{name:string,hash:string,bytes:number}|null}
type Job={job:string,version:string,hash:string,created:number,finished:number,state:string,reason:string,report?:CheckResult|null,output?:Output}
type Status={enabled:boolean,paused:boolean,jobs:Job[],more?:string|null}
type Review={ticket:string,owner:string,version:string,hash:string,files:number,enabled:boolean,paused:boolean,format?:'pdf',language?:Locale}
const pendingJob=(job:Job)=>activeBackground(job.state)||activeBackgroundReport(job.output?.state)

export function ProjectJobs({c,locale,version,autoReview=false,all=false,onServiceChange,report}:{c:Controller,locale:Locale,version?:Version,autoReview?:boolean,all?:boolean,onServiceChange?:()=>void,report?:BackgroundReport}){
  const chat=c.active
  const selected=version??backgroundVersion(chat)
  if(!chat)return null
  return <Queue key={chat.id+':'+(selected?.id??'')} owner={chat.id} versions={chat.versions} version={selected}
    eligible={!!selected&&backgroundVersion(chat)?.id===selected.id} locale={locale} locked={c.busy} autoReview={autoReview} all={all} onServiceChange={onServiceChange} report={report}/>
}

function Queue({owner,versions,version,eligible,locale,locked,autoReview,all,onServiceChange,report}:{owner:string,versions:Version[],version?:Version,eligible:boolean,locale:Locale,locked:boolean,autoReview:boolean,all:boolean,onServiceChange?:()=>void,report?:BackgroundReport}) {
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  const [status,setStatus]=useState<Status>()
  const [older,setOlder]=useState<Job[]>([])
  const [olderMore,setOlderMore]=useState<string|null>()
  const [review,setReview]=useState<Review>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState(false)
  const mounted=useRef(false),running=useRef(false),attemptedReview=useRef(false)
  const action=useCallback(async(kind:'status'|'preview'|'queue'|'cancel'|'enable'|'resume_report'|'reveal_report'|'older',job?:string,approved?:Review,output?:BackgroundReport)=>{
    if(running.current)return
    running.current=true
    if(kind!=='status'){setBusy(true);setError(false)}
    try{
      if(kind==='preview'){
        if(!version||!eligible)throw Error('project_scope')
        const hash=await digest(version.files)
        const result=await studio<Review>({op:'project_jobs',action:'preview',owner,version:version.id,hash,...output})
        if(result.owner!==owner||result.version!==version.id||result.hash!==hash||typeof result.ticket!=='string'||!Number.isInteger(result.files)||result.files!==Object.keys(version.files).length||result.format!==output?.format||result.language!==output?.language)throw Error('project_scope')
        if(mounted.current)setReview(result)
      }else{
        if(kind==='enable'){await studio({op:'watch',action:'enable',he});onServiceChange?.()}
        if(kind==='reveal_report'&&job)await studio({op:'project_jobs',action:kind,owner,job})
        const request=kind==='queue'&&approved?{action:'queue',version:approved.version,hash:approved.hash,ticket:approved.ticket,...(approved.format?{format:approved.format,language:approved.language}:{})}:
          (kind==='cancel'||kind==='resume_report'||kind==='older')&&job?{action:kind,job}:{action:'status'}
        const result=await studio<Status>({op:'project_jobs',owner,...request})
        if(typeof result.enabled!=='boolean'||typeof result.paused!=='boolean'||!Array.isArray(result.jobs))throw Error('project_status')
        if(mounted.current){
          setError(false)
          if(kind==='older'){
            setOlder(current=>[...current,...result.jobs.filter(row=>!current.some(old=>old.job===row.job))])
            setOlderMore(result.more??null)
          }else{
            setStatus(result)
            if(kind!=='status'){setOlder([]);setOlderMore(undefined)}
            if(kind==='queue'||result.jobs.some(j=>j.version===version?.id&&pendingJob(j)))setReview(undefined)
          }
        }
      }
    }catch{
      if(mounted.current){setError(true);if(kind==='queue'||kind==='preview')setReview(undefined)}
    }finally{
      running.current=false
      if(mounted.current)setBusy(false)
    }
  },[owner,version,eligible,he,onServiceChange])
  useEffect(()=>{
    mounted.current=true
    const refresh=()=>void action('status')
    if(autoReview&&eligible&&!attemptedReview.current){attemptedReview.current=true;void action('preview',undefined,undefined,report).then(refresh)}
    else refresh()
    window.addEventListener('focus',refresh)
    const timer=window.setInterval(refresh,2500)
    return ()=>{mounted.current=false;window.clearInterval(timer);window.removeEventListener('focus',refresh)}
  },[action,autoReview,eligible,report])
  const recent=status?.jobs??[]
  const jobs=[...recent,...older.filter(job=>!recent.some(row=>row.job===job.job))]
  const more=olderMore===undefined?status?.more:olderMore
  const selectedJobs=all||!version?jobs:jobs.filter(j=>j.version===version.id)
  const pending=jobs.some(j=>j.version===version?.id&&pendingJob(j))
  const labels:Record<string,string>={queued:t('Queued','בתור'),checking:t('Checking now','מתבצעת בדיקה'),deferred:t('Waiting for resources','בהמתנה למשאבים'),passed:t('Check passed','הבדיקה עברה'),failed:t('Check failed','הבדיקה נכשלה'),cancelled:t('Cancelled','בוטלה'),
    memory:t('Waiting for free memory','בהמתנה לזיכרון פנוי'),disk:t('Waiting for storage space','בהמתנה לאחסון פנוי'),battery:t('Waiting for power','בהמתנה לחיבור לחשמל'),busy:t('Waiting for the Mac to be idle','בהמתנה לסיום פעילות במחשב'),
    stale:t('The saved project changed or is unavailable.','הפרויקט השמור השתנה או אינו זמין.'),timeout:t('Check exceeded the time limit.','הבדיקה חרגה מהזמן שהוקצב.'),paused:t('Paused','מושהה'),disabled:t('Service disabled','השירות כבוי')}
  const label=(j:Job)=>activeBackground(j.state)&&!status?.enabled?labels.disabled:activeBackground(j.state)&&status?.paused?labels.paused:labels[j.state]??t('Unknown','לא ידוע')
  const outputLabels:Record<string,string>={awaiting_check:t('Waiting for project check','בהמתנה לבדיקת הפרויקט'),queued:t('PDF report queued','דוח PDF בתור'),rendering:t('Preparing PDF report','הכנת דוח PDF'),deferred:t('PDF report waiting for resources','דוח PDF בהמתנה למשאבים'),complete:t('PDF report saved','דוח PDF נשמר'),cancelled:t('PDF report cancelled','דוח PDF בוטל'),failed:t('PDF report could not be saved','לא ניתן היה לשמור את דוח ה־PDF'),blocked:t('PDF report awaits a completed check','דוח PDF ממתין לבדיקה שהושלמה'),render_failed:t('Local PDF rendering failed','יצירת PDF מקומית נכשלה'),artifact_changed:t('The saved report could not be verified','לא ניתן לאמת את הדוח השמור'),receipt_changed:t('The check receipt changed','קבלת הבדיקה השתנתה')}
  const outputLabel=(output:Output)=>activeBackgroundReport(output.state)&&!status?.enabled?labels.disabled:activeBackgroundReport(output.state)&&status?.paused?labels.paused:outputLabels[output.state]??t('Unknown','לא ידוע')
  const date=(seconds:number)=>new Date(seconds*1000).toLocaleString(he?'he-IL':'en',{dateStyle:'short',timeStyle:'short'})
  const refresh=t('Refresh project checks','רענון בדיקות הפרויקט')
  return <section className="sdProjectJobs" aria-label={t('Background project checks','בדיקות פרויקט ברקע')} aria-busy={busy}>
    <header><strong><Clock3 size={15} aria-hidden/>{t('Background project checks','בדיקות פרויקט ברקע')}</strong>
      <button title={refresh} aria-label={refresh} disabled={busy} onClick={()=>void action('status')}><RefreshCw size={15}/></button></header>
    {eligible&&!review&&!pending&&<div className="sdProjectJobActions"><button type="button" disabled={locked||busy} onClick={()=>void action('preview')}>
      {t('Run checks in background','הרצת בדיקות ברקע')}
    </button><button type="button" disabled={locked||busy} onClick={()=>void action('preview',undefined,undefined,{format:'pdf',language:locale})}>
      {t('Run checks and save PDF','הרצת בדיקות ושמירת PDF')}</button></div>}
    {review&&<div className="sdProjectJobReview">
      <strong>{review.format?t('Review one check and PDF report','סקירת בדיקה ודוח PDF'):t('Review one local check','סקירת בדיקה מקומית אחת')}</strong>
      <bdi>{version?.title}</bdi>
      <small>{t('Version','גרסה')} {versions.findIndex(v=>v.id===review.version)+1} · {review.files} {t('source files','קובצי מקור')}</small>
      <small>{t('Source digest','טביעת המקור')} <code dir="ltr">{review.hash}</code></small>
      <p>{t('The optional login helper will check syntax, supported TypeScript and discovered Node/Python tests in a disposable local copy. It runs once when the Mac is idle. No model, network or package installation is used.',
        'שירות הכניסה האופציונלי יבדוק תחביר, TypeScript נתמך ובדיקות Node/Python שהתגלו בעותק מקומי זמני. הבדיקה תרוץ פעם אחת כשהמחשב פנוי. לא יופעל מודל, חיבור לרשת או התקנת חבילות.')}</p>
      {review.format&&<p>{t('After the check is saved, the helper will create a local PDF with its actual results and the source digest, including any failures. The report language is ','לאחר שמירת הבדיקה, השירות יצור PDF מקומי עם תוצאותיה בפועל וטביעת המקור, כולל כישלונות. שפת הדוח היא ')}{review.language==='he'?t('Hebrew','עברית'):t('English','אנגלית')}.</p>}
      {status&&!status.enabled&&<button disabled={busy} onClick={()=>void action('enable')}>{t('Enable background service at login','הפעלת שירות הרקע בכניסה למחשב')}</button>}
      {status?.enabled&&status.paused&&<small>{t('The service is paused. This check will wait until it is resumed.','השירות מושהה. הבדיקה תמתין לחידוש הפעילות.')}</small>}
      <div className="sdProjectJobActions">
        <button disabled={busy} onClick={()=>setReview(undefined)}>{t('Cancel','ביטול')}</button>
        <button className="sdPrimary" disabled={locked||busy||!status?.enabled} onClick={()=>void action('queue',undefined,review)}>{review.format?t('Queue check and report','הכנסת הבדיקה והדוח לתור'):t('Queue this check','הכנסת הבדיקה לתור')}</button>
      </div>
    </div>}
    {error&&<p role="alert">{t('Could not confirm the project or background service. Refresh the status and review again.','לא ניתן היה לאמת את הפרויקט או שירות הרקע. רעננו את המצב ובדקו שוב.')}</p>}
    {selectedJobs.map(job=><div className="sdProjectJob" key={job.job}>
      <bdi>{versions.find(v=>v.id===job.version)?.title??t('Saved project','פרויקט שמור')}</bdi>
      <small>{t('Version','גרסה')} {versions.findIndex(v=>v.id===job.version)+1} · {date(job.created)}</small>
      <span role="status">{label(job)}</span>
      {job.reason&&labels[job.reason]&&job.reason!==job.state&&<small>{labels[job.reason]}</small>}
      {job.finished>0&&<small>{date(job.finished)}</small>}
      <details><summary>{t('Source digest','טביעת המקור')}</summary><code dir="ltr">{job.hash}</code></details>
      {job.report&&<ul>{messagesFor(job.report,locale).map((item,i)=><li key={i} dir="auto">{item}</li>)}</ul>}
      {job.output&&<div className="sdProjectJobReport">
        <span role="status">{outputLabel(job.output)}</span>
        {job.output.reason&&<small>{outputLabels[job.output.reason]??labels[job.output.reason]??job.output.reason}</small>}
        {job.output.finished>0&&<small>{date(job.output.finished)}</small>}
        {job.output.state==='complete'&&job.output.receipt&&<>
          <bdi>{job.output.receipt.name}</bdi><small>{job.output.receipt.bytes.toLocaleString()} {t('bytes','בתים')}</small>
          <details><summary>{t('PDF digest','טביעת PDF')}</summary><code dir="ltr">{job.output.receipt.hash}</code></details>
          <button disabled={busy} onClick={()=>void action('reveal_report',job.job)}>{t('Show PDF in Finder','הצגת PDF ב־Finder')}</button>
        </>}
        {job.report&&['cancelled','failed','blocked'].includes(job.output.state)&&<>
          {!status?.enabled&&<button disabled={busy} onClick={()=>void action('enable')}>{t('Enable background service at login','הפעלת שירות הרקע בכניסה למחשב')}</button>}
          <button disabled={busy||!status?.enabled} onClick={()=>void action('resume_report',job.job)}>{t('Continue report','המשך הדוח')}</button>
        </>}
      </div>}
      {pendingJob(job)&&<button disabled={busy} onClick={()=>void action('cancel',job.job)}>{activeBackground(job.state)?job.output?t('Cancel check and report','ביטול הבדיקה והדוח'):t('Cancel check','ביטול הבדיקה'):t('Cancel report','ביטול הדוח')}</button>}
    </div>)}
    {more&&<button disabled={busy} onClick={()=>void action('older',more)}>{t('Show earlier checks and reports','הצגת בדיקות ודוחות קודמים')}</button>}
    {!all&&version&&jobs.some(j=>j.version!==version.id)&&<small>{t('Checks on other versions are shown when those versions are selected.','בדיקות של גרסאות אחרות מוצגות כשבוחרים בהן.')}</small>}
  </section>
}
