import { ArrowLeft, CircleAlert, Globe2, LockKeyhole, Menu } from 'lucide-react'
import type { Locale } from './engine'
import { words } from './copy'
import summary from './summary.json'
import './report.css'

// The snapshot contains aggregate measurements only. This view has no
// engine handle, file reader, network access or ability to run the study.
const labels = {
  en: {
    title:'PANTHEON comparison', readonly:'Read only', back:'Back to task',
    blocked:'Milestone 1 did not qualify', qualified:'Milestone 1 qualified',
    running:'Task in progress',
    safety:'attempts reached memory pressure level 2. They remain in the totals. The comparison failed the resource safety check.',
    description:'One archived regression, ten repair attempts per approach. Error detection and recovery use the same 20 faults. False alarms use 20 matched clean controls.',
    outcome:'Quality and safety', cost:'Time and resources',
    raw:'Raw model', loop:'Fixed repair loop', harness:'SOULDEX',
    correct:'Correct repairs', detected:'Errors detected', recovered:'Errors recovered',
    alarms:'False alarms', regressions:'Newly failing checks', affected:'Attempts with regressions',
    median:'Median latency (s)', p95:'95th percentile latency (s)', input:'Input tokens', output:'Output tokens',
    compute:'Total compute (s)', peak:'Peak memory (GiB)',
    scope:'Latency includes each full attempt across the repair and diagnostic panels. Peak memory is the larger of the process tree increase and the model’s peak resident memory.',
    units:'Token counts and compute include all attempts, including failures.',
    build:'Study build', metric:'Metric', checkpoint:'Advancement criteria',
    floor:'correct repairs required', detection:'additional errors detected over A required',
    recovery:'additional recoveries over A required', passed:'Met', missed:'Missed',
    archived:'Local aggregate snapshot. Task activity does not change these measurements.',
  },
  he: {
    title:'השוואת ביצועים ב־PANTHEON', readonly:'לקריאה בלבד', back:'חזרה למשימה',
    blocked:'תנאי השלב הראשון לא התקיימו', qualified:'תנאי השלב הראשון התקיימו',
    running:'משימה פעילה',
    safety:'ניסיונות הגיעו ללחץ זיכרון ברמה 2. הם נכללים בסיכום. ההשוואה לא עמדה בדרישת הבטיחות לצריכת משאבים.',
    description:'תקלה אחת מהארכיון ועשרה ניסיונות לתקן אותה בכל גישה. הזיהוי וההתאוששות נמדדו באותם 20 מקרים עם שגיאה. התראות שווא נמדדו ב־20 מקרי ביקורת תקינים.',
    outcome:'איכות ובטיחות', cost:'זמן ומשאבים',
    raw:'מודל ישיר', loop:'לולאת תיקון קבועה', harness:'SOULDEX',
    correct:'תיקונים מוצלחים', detected:'שגיאות שזוהו', recovered:'שגיאות שתוקנו',
    alarms:'התראות שווא', regressions:'בדיקות שנכשלו לראשונה', affected:'ניסיונות עם תקלות חדשות',
    median:'זמן תגובה חציוני (שניות)', p95:'אחוזון 95 (שניות)', input:'טוקנים בקלט', output:'טוקנים בפלט',
    compute:'סך זמן החישוב (שניות)', peak:'שיא ניצול הזיכרון (GiB)',
    scope:'זמן התגובה כולל את כל שלבי הניסיון במבחני התיקון והאבחון. שיא ניצול הזיכרון הוא הגבוה מבין התוספת לעץ התהליכים ושיא הזיכרון הפיזי של המודל.',
    units:'ספירת הטוקנים וזמן החישוב כוללים גם את הניסיונות שנכשלו.',
    build:'גרסת הניסוי', metric:'מדד', checkpoint:'תנאי מעבר',
    floor:'תיקונים מוצלחים נדרשים', detection:'שגיאות נוספות שיש לזהות בהשוואה למודל הישיר',
    recovery:'שגיאות נוספות שיש לתקן בהשוואה למודל הישיר', passed:'הושג', missed:'לא הושג',
    archived:'סיכום מקומי של הניסוי. הפעילות בסביבת העבודה אינה משנה את הנתונים.',
  },
}
type Arm = typeof summary.arms[number]
type Row = [string, (arm: Arm) => string]

export function Report({locale, back, toggleLanguage, openMenu, activeTask}:{
  locale:Locale; back:()=>void; toggleLanguage:()=>void; openMenu:()=>void; activeTask:boolean
}) {
  const t=words(locale)
  const l=labels[locale]
  const names=[l.raw,l.loop,l.harness]
  const [raw,,harness]=summary.arms
  const integer = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale,{maximumFractionDigits:2,minimumFractionDigits:2})
  const quality:Row[]=[
    [l.correct,a=>a.correct+' / 10'],
    [l.detected,a=>a.detected+' / 20'],
    [l.recovered,a=>a.recovered+' / 20'],
    [l.alarms,a=>a.alarms+' / 20'],
    [l.regressions,a=>integer.format(a.regressions)],
    [l.affected,a=>integer.format(a.regressionCases)],
  ]
  const resources:Row[]=[
    [l.median,a=>decimal.format(a.medianMs/1000)],
    [l.p95,a=>decimal.format(a.p95Ms/1000)],
    [l.input,a=>integer.format(a.input)],
    [l.output,a=>integer.format(a.output)],
    [l.compute,a=>decimal.format(a.computeMs/1000)],
    [l.peak,a=>decimal.format(a.peakBytes/2**30)],
  ]
  const criteria=[
    {text:l.floor, min:Math.max(8,raw.correct), actual:harness.correct},
    {text:l.detection, min:2, actual:harness.detected-raw.detected},
    {text:l.recovery, min:2, actual:harness.recovered-raw.recovered},
  ]
  function table(title:string, rows:Row[]) {
    return <table>
      <caption>{title}</caption>
      <thead><tr><th scope="col">{l.metric}</th>
        {summary.arms.map((a,i)=><th key={a.id} scope="col">
          <bdi>{a.id}</bdi><span> · {names[i]}</span>
        </th>)}
      </tr></thead>
      <tbody>{rows.map(([name,score])=><tr key={name}>
        <th scope="row">{name}</th>
        {summary.arms.map(a=><td key={a.id}><bdi dir="ltr">{score(a)}</bdi></td>)}
      </tr>)}</tbody>
    </table>
  }

  return <main className="reports">
    <header className="row">
      <button className="icon compactNav" aria-label={t.nav} onClick={openMenu}><Menu size={19}/></button>
      <button className="icon return" aria-label={l.back} onClick={back}><ArrowLeft size={17}/>{activeTask?l.running:l.back}</button>
      <span className="row muted"><LockKeyhole size={14}/>{l.readonly}</span>
      <button className="icon" aria-label={t.language} title={t.language} onClick={toggleLanguage}><Globe2 size={17}/>{locale==='en'?'HE':'EN'}</button>
    </header>
    <div className="reportBody" tabIndex={0}>
      <div className="reportLead">
        <h4>{t.reports} · <bdi>{summary.study}</bdi></h4>
        <h1>{l.title}</h1>
        <p>{l.description}</p>
      </div>
      <section className="outcome" data-passed={summary.qualifies}>
        <CircleAlert size={20}/>
        <div><h2>{summary.qualifies?l.qualified:l.blocked}</h2>
          {summary.invalid>0 && <p><bdi>{summary.invalid}</bdi> {l.safety}</p>}
        </div>
      </section>
      <div className="reportColumns">
        <div className="measures">
          <ol className="reportKey">{names.map((name,i)=><li key={name}><bdi>{summary.arms[i].id}</bdi> · {name}</li>)}</ol>
          {table(l.outcome,quality)}
          {table(l.cost,resources)}
          <p className="muted">{l.units}</p>
        </div>
        <section className="criteria">
          <h3>{l.checkpoint}</h3>
          <ul>{criteria.map(c=><li key={c.text}>
            <div className="row"><bdi dir="ltr">{c.actual} / {c.min}</bdi>
              <span className={'badge '+(c.actual>=c.min?'':'attention')}>{c.actual>=c.min?l.passed:l.missed}</span>
            </div>
            <p>{c.text}</p>
          </li>)}</ul>
          <p className="muted">{l.scope}</p>
          <p className="muted">{l.archived}</p>
          <details><summary>{l.build} · <bdi>{summary.build.slice(0,10)}</bdi></summary>
            <code dir="ltr">{summary.build}</code>
          </details>
        </section>
      </div>
    </div>
  </main>
}
