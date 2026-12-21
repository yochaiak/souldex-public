import {WatchScope} from './WatchCalculation'
import {WatchHistory,type Inventory} from './WatchHistory'
import {useCallback,useEffect,useRef,useState} from 'react'
import {Clock3,RefreshCw} from 'lucide-react'
import type {Controller,Locale} from './kinds'
import {studio} from './tools'
import {ProjectJobs} from './ProjectJobs'
import './background.css'

type Minutes=15|60|1440
type Schedule={turn?:string,quality?:boolean,history?:Inventory[],token:string,minutes:Minutes,last:number,changed:boolean,state:string}
type Status={enabled:boolean,paused:boolean,tasks:number,changes:number,state:string,jobs:Schedule[],projectPending?:number}
type Action='status'|'enable'|'disable'|'pause'|'resume'|'add'|'remove'|'ack'
type Props={c:Controller,locale:Locale,report?:boolean}

export function Background({c,locale,report}:Props){
  // Never render the last conversation's schedules while loading another.
  return <Checks key={c.active?.id??''} c={c} locale={locale} report={report}/>
}

function Checks({c,locale,report}:Props){
  const owner=c.active?.id,he=locale==='he'
  const t=(en:string,iw:string)=>he?iw:en
  const [snapshot,setSnapshot]=useState<Status>()
  const [pending,setPending]=useState(false)
  const [failed,setFailed]=useState(false)
  const [choice,choose]=useState('')
  const [turn,selectTurn]=useState('')
  const [quality,checkQuality]=useState(false)
  const [minutes,interval]=useState<Minutes>(60)
  const running=useRef(false)
  const mounted=useRef(false)
  const sources=(c.active?.datasets??[]).filter(d=>!d.live)
  const names=new Map(sources.map(d=>[d.id,d.name]))
  const jobs=owner?snapshot?.jobs.filter(j=>names.has(j.token))??[]:[]
  const available=sources.filter(d=>!jobs.some(j=>j.token===d.id))
  const selected=available.find(d=>d.id===choice)
  const eligible=selected&&!selected.directory&&selected.files===1&&!selected.skipped&&/\.(?:csv|tsv|parquet|arrow|feather)$/iu.test(selected.name)
  const messages=c.active?.messages??[]
  const recipes=messages.flatMap((m,i)=>{
    const question=messages[i-1],ref=question?.datasets?.[0]
    return m.role==='assistant'&&m.state==='done'&&m.data?.recheck&&question?.role==='user'&&
      ref&&question.datasets?.length===1&&ref.version===m.data.version?
      [{id:m.id,question:question.content,spec:m.data.recheck,ref}]:[]
  })
  const options=recipes.filter(r=>r.ref.id===selected?.id&&r.ref.version===selected.version).reverse()
  const chosen=options.find(r=>turn===r.id)
  const notify=useCallback(async(action:Action,token?:string,period?:Minutes,inspect=false,receipt?:string)=>{
    if(running.current||token&&!owner)return
    running.current=true
    setPending(true)
    setFailed(false)
    try{
      const result=await studio<Status>({op:'watch',action,he,...(owner?{owner}:{}),
        ...(token?{token}:{}),...(period?{minutes:period}:{}),...(inspect?{quality:true}:{}),...(receipt?{turn:receipt}:{})})
      if(!result||typeof result.enabled!=='boolean'||typeof result.paused!=='boolean'||
         !Array.isArray(result.jobs))throw Error('watch_status')
      if(mounted.current){
        setSnapshot(result)
        if(action==='add'||action==='disable'){choose('');checkQuality(false);selectTurn('')}
      }
    }catch{
      if(mounted.current){setSnapshot(undefined);setFailed(true)}
    }finally{
      running.current=false
      if(mounted.current)setPending(false)
    }
  },[owner,he])
  const serviceChanged=useCallback(()=>void notify('status'),[notify])
  useEffect(()=>{
    mounted.current=true
    const refresh=()=>void notify('status')
    refresh()
    window.addEventListener('focus',refresh)
    return ()=>{mounted.current=false;window.removeEventListener('focus',refresh)}
  },[notify])
  const frequency=(n:Minutes)=>n===15?t('Every 15 minutes','כל 15 דקות'):n===60?t('Hourly','כל שעה'):t('Daily','כל יום')
  const labels:Record<string,string>={
    ready:t('On','פעיל'),battery:t('Waiting for power','בהמתנה לחיבור לחשמל'),
    busy:t('Waiting for the Mac to be idle','בהמתנה לסיום פעילות במחשב'),
    memory:t('Waiting for free memory','בהמתנה לזיכרון פנוי'),
    disk:t('Waiting for storage space','בהמתנה למקום פנוי באחסון'),
    timeout:t('Check exceeded 42 seconds. Try a smaller source.','הבדיקה חרגה מ־42 שניות. נסו מקור קטן יותר.'),
    unchecked:t('Check incomplete. The previous result is unchanged.','הבדיקה לא הושלמה. התוצאה הקודמת נשמרה.'),
    baseline:t('The source changed before verification. Rerun the question and reschedule.','המקור השתנה לפני האימות. יש לשאול שוב ולתזמן מחדש.'),
    schema:t('The columns or units changed. Check the source before rescheduling.','העמודות או היחידות השתנו. בדקו את המקור לפני תזמון מחדש.'),
    missing:t('Source unavailable','המקור אינו זמין'),checking:t('Checking…','בבדיקה…'),
    paused:t('Paused','מושהה'),disabled:t('Off','כבוי')
  }
  const state=(key:string)=>labels[key]??t('Status unknown','מצב לא ידוע')
  const refreshLabel=t('Refresh background status','רענון מצב הבדיקות ברקע')
  const fmt=new Intl.DateTimeFormat(he?'he-IL':'en-US',{dateStyle:'short',timeStyle:'short'})
  return <section className="sdBackground" aria-busy={pending}>
    <div className="sdWatchHead">
      <strong><Clock3 size={16} aria-hidden/>{t('Background checks','בדיקות ברקע')}</strong>
      {snapshot&&<span role="status">{state(!snapshot.enabled?'disabled':snapshot.paused?'paused':snapshot.state)}</span>}
      <button type="button" title={refreshLabel} aria-label={refreshLabel} disabled={pending}
        onClick={()=>void notify('status')}><RefreshCw size={14} aria-hidden/></button>
    </div>
    <p>{t('The optional menu bar service starts at login. It checks selected sources for file changes and keeps totals for up to 12 versions. Everything runs locally without a model.',
      'השירות האופציונלי בשורת התפריטים מתחיל בכניסה למחשב. הוא בודק שינויים בקבצים שבחרתם ושומר סיכומים של עד 12 גרסאות. כל הבדיקות מקומיות, ללא מודל.')}</p>
    {failed&&<p role="alert">{t('Couldn’t confirm the service status. Refresh before trying again.',
      'לא ניתן לאמת את מצב השירות. רעננו את המצב לפני ניסיון נוסף.')}</p>}
    {snapshot&&<>
      <div className="sdLibraryRow">
        {snapshot.enabled?<>
          <button type="button" disabled={pending} onClick={()=>void notify(snapshot.paused?'resume':'pause')}>
            {snapshot.paused?t('Resume all','חידוש כל הבדיקות'):t('Pause all','השהיית כל הבדיקות')}</button>
          <button type="button" className="sdDangerText" disabled={pending} onClick={()=>void notify('disable')}>
            {t('Disable service','כיבוי השירות')}</button>
        </>:<button type="button" className="sdPrimary" disabled={pending} onClick={()=>void notify('enable')}>
          {t('Enable at login','הפעלה בכניסה למחשב')}</button>}
      </div>
      <small>{t('All conversations','כל השיחות')} · {t('Schedules','לוחות זמנים')} {snapshot.tasks} · {t('Changes','שינויים')} {snapshot.changes}</small>
      {!!snapshot.projectPending&&<small>{t('Project checks pending','בדיקות פרויקט ממתינות')} {snapshot.projectPending}</small>}
      {snapshot.enabled&&<p>{t('Disabling removes the service and keeps schedules inactive until you enable it again.',
        'כיבוי מסיר את השירות. לוחות הזמנים נשמרים ללא פעילות עד להפעלה חוזרת.')}</p>}
      {!snapshot.enabled&&snapshot.tasks>0&&<p>{t('Enabling will reactivate saved schedules across conversations.',
        'הפעלה מחדש תחזיר לפעילות את לוחות הזמנים השמורים בכל השיחות.')}</p>}
      {report&&jobs.length===0&&<p>{t('There are no scheduled sources in this conversation.','אין מקורות מתוזמנים בשיחה הזו.')}</p>}
      {jobs.map(job=>{
        const calculation=recipes.find(r=>r.id===job.turn&&r.ref.id===job.token)
        return <div className="sdWatchJob" key={job.token}>
        <bdi>{names.get(job.token)}</bdi>
        <small>{frequency(job.minutes)} · {state(!snapshot.enabled?'disabled':snapshot.paused?'paused':job.state)}</small>
        {calculation&&<><bdi>{calculation.question}</bdi>
          <WatchScope spec={calculation.spec} locale={locale}/></>}
        {job.quality&&<small>{t('Row and missing value checks','בדיקות שורות וערכים חסרים')}</small>}
        <small>{job.last>0?t('Last successful check','בדיקה מוצלחת אחרונה')+' · '+fmt.format(job.last*1000):
          t('Awaiting first check','ממתין לבדיקה ראשונה')}</small>
        {job.history?.length?<WatchHistory key={job.history.map(h=>`${h.version}:${h.at}`).join('|')} spec={calculation?.spec} history={job.history} locale={locale} expanded={!!report}/>:null}
        <div className="sdLibraryRow">
          {job.changed&&<><span>{t('Change detected','זוהה שינוי')}</span>
            <button type="button" disabled={pending} onClick={()=>void notify('ack',job.token)}>
              {t('Mark as seen','סימון כנצפה')}</button></>}
          <button type="button" disabled={pending} onClick={()=>void notify('remove',job.token)}>
            {t('Remove schedule','הסרת לוח הזמנים')}</button>
        </div>
      </div>})}
      {snapshot.enabled&&(!owner||!sources.length)&&<p>{t('Attach local files or a folder to this conversation to schedule a recurring data check.',
        'כדי לתזמן בדיקת נתונים חוזרת, צרפו לשיחה קבצים מקומיים או תיקייה.')}</p>}
      {snapshot.enabled&&owner&&available.length>0&&<div className="sdWatchAdd">
        <label>{t('Source in this conversation','מקור בשיחה הזו')}
          <select disabled={pending} value={selected?.id??''} onChange={e=>{choose(e.target.value);checkQuality(false);selectTurn('')}}>
            <option value="">{t('Choose a file or folder','בחירת קובץ או תיקייה')}</option>
            {available.map(d=><option key={d.id} value={d.id} dir="auto">{d.name}</option>)}
          </select>
        </label>
        <label>{t('Frequency','תדירות')}
          <select disabled={pending} value={minutes} onChange={e=>interval(Number(e.target.value) as Minutes)}>
            {([15,60,1440] as const).map(n=><option key={n} value={n}>{frequency(n)}</option>)}
          </select>
        </label>
        {eligible&&options.length>0&&<div className="sdCalculationChoice">
          <label>{t('Repeat a calculation from chat','חזרה על חישוב מהשיחה')}
            <select disabled={pending} value={chosen?.id??''} onChange={e=>{selectTurn(e.target.value);checkQuality(false)}}>
              <option value="">{t('No calculation','ללא חישוב')}</option>
              {options.map(r=><option key={r.id} value={r.id} dir="auto">{r.question}</option>)}
            </select>
          </label>
          {chosen&&<>
            <WatchScope spec={chosen.spec} locale={locale}/>
            <small>{t('Checks this result against the original file, then repeats these calculations when the file changes. Saves totals and missing counts here. Each check has 42 seconds.',
              'התוצאה תיבדק מול הקובץ המקורי. בכל שינוי החישוב יבוצע מחדש והסיכומים וספירות החסרים יישמרו כאן. לכל בדיקה מוקצות 42 שניות.')}</small>
          </>}
        </div>}
        {eligible&&!chosen&&<div className="sdQualityChoice">
          <label><input type="checkbox" disabled={pending} checked={quality} onChange={e=>checkQuality(e.target.checked)}/>
            {t('Count rows and missing values','ספירת שורות וערכים חסרים')}</label>
          <small>{t('Reads this table on the first check and after changes. Saves column names and counts in this conversation. Up to 128 columns and 42 seconds per check.',
            'הטבלה תיסרק בבדיקה הראשונה ואחרי שינויים. שמות העמודות והספירות יישמרו בשיחה הזו. עד 128 עמודות ו־42 שניות לבדיקה.')}</small>
        </div>}
        <button type="button" disabled={pending||!selected||!!turn&&!chosen}
          onClick={()=>{if(selected)void notify('add',selected.id,minutes,!!eligible&&quality,chosen?.id)}}>
          {chosen?t('Schedule this calculation','תזמון החישוב הזה'):t('Schedule this source','תזמון למקור הזה')}</button>
      </div>}
      {!!c.active?.versions.length&&<ProjectJobs c={c} locale={locale} all onServiceChange={serviceChanged}/>}
    </>}
  </section>
}
