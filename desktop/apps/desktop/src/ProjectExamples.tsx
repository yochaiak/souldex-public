import {BookOpen,RefreshCw} from 'lucide-react'
import {useEffect,useRef,useState} from 'react'
import {words} from './copy'
import {lookup,type ProjectEvidence} from './projectEvidence'
import type {AttachedFiles,Locale,Task} from './engine'
import {bit} from './CombinedList'
import {textLists,combinedCode,type Answer} from './ExampleAnswer'
import './projectExamples.css'

const labels={
  en:{
    check:'Check project examples', refresh:'Check again', loading:'Checking verified changes…',
    heading:'Earlier example',conflict:'Conflicting examples',empty:'No matching examples',
    help:'This is how an earlier rule would handle the new input. Choose the result you want above.',
    warning:'Earlier rules give different results for this input. Choose the one you want above.',
    listHelp:'Compare the earlier choices below with your answers. You can choose a different combination.',
    fields:{empty:'Empty labels',trim:'Spaces',case:'Case',nfc:'Unicode'},
    newChoice:'Your choices differ from every earlier example shown here. You can still verify them in a new draft.',
    agrees:'Matches your choices so far',differs:'Different choice',
    excluded:'An earlier rule conflicts with this check',line:'Line',
    evidence:'Source evidence',tests:'Examples used',source:'Source task',digest:'Patch digest',
    error:'Could not verify the project examples. You can still answer this question.',
    expired:'Check again for current project examples.',
  },
  he:{
    check:'בדיקת דוגמאות מהפרויקט',refresh:'בדיקה חוזרת',loading:'מתבצעת בדיקה של תיקונים מאומתים…',
    heading:'דוגמה קודמת',conflict:'דוגמאות סותרות',empty:'לא נמצאו דוגמאות מתאימות',
    help:'זו התוצאה שהכלל הקודם היה מחזיר עבור הקלט החדש. אפשר לבחור למעלה את התוצאה הרצויה.',
    warning:'כללים קודמים נותנים תוצאות שונות עבור הקלט הזה. אפשר לבחור למעלה את התוצאה הרצויה.',
    listHelp:'אפשר להשוות בין הכללים הקודמים לתשובות שבחרת. כל שילוב זמין לבדיקה חדשה.',
    fields:{empty:'תוויות ריקות',trim:'רווחים',case:'גודל אותיות',nfc:'יוניקוד'},
    newChoice:'הבחירות שלך שונות מכל הדוגמאות המוצגות. אפשר לבדוק אותן בטיוטה חדשה.',
    agrees:'מתאים לבחירות שלך עד כה',differs:'בחירה שונה',
    excluded:'בדיקה נוכחית שוללת כלל קודם',line:'שורה',
    evidence:'פרטי המקור',tests:'דוגמאות ששימשו לזיהוי הכלל',source:'משימת המקור',digest:'טביעת התיקון',
    error:'לא ניתן לאמת את הדוגמאות מהפרויקט. עדיין אפשר לענות על השאלה.',
    expired:'כדי להציג דוגמאות עדכניות מהפרויקט יש לבצע בדיקה חוזרת.',
  },
}

type Status='idle'|'loading'|'expired'|'error'|ProjectEvidence
type Props={workspace:string;task:Task;locale:Locale;files:AttachedFiles;answer:Answer}

export function ProjectExamples({workspace,task,locale,files,answer}:Props){
  const l=labels[locale]
  const t=words(locale)
  const [status,setStatus]=useState<Status>('idle')
  const current=useRef(0)
  const q=task.question
  const probes=q?.kind==='text_set'?[q.probe,...(q.extra??[])]:[]
  const code=combinedCode(answer)
  const chosen=probes.map(p=>{
    if(code!==undefined)return bit(code,p)
    const value=typeof answer==='string'?answer:Array.isArray(answer)?undefined:answer[p]
    return textLists[p].findIndex(v=>v===value)
  })
  const agrees=(values:boolean[])=>values.every((v,i)=>chosen[i]===-1||chosen[i]===Number(v))

  useEffect(()=>{
    const expire=()=>{
      current.current++
      setStatus(value=>value==='idle'?'idle':'expired')
    }
    const hide=()=>{if(document.visibilityState!=='visible')expire()}
    window.addEventListener('blur',expire)
    document.addEventListener('visibilitychange',hide)
    return ()=>{
      current.current++
      window.removeEventListener('blur',expire)
      document.removeEventListener('visibilitychange',hide)
    }
  },[])
  useEffect(()=>{
    if(status!=='loading'&&typeof status!=='object')return
    const timer=window.setTimeout(()=>{
      current.current++
      setStatus(status==='loading'?'error':'expired')
    },status==='loading'?8000:30000)
    return ()=>window.clearTimeout(timer)
  },[status])

  const read=async()=>{
    const request=++current.current
    setStatus('loading')
    try{
      const matches=await lookup(workspace,task,files)
      if(current.current===request)setStatus(matches)
    }catch{
      if(current.current===request)setStatus('error')
    }
  }
  const resolved=typeof status==='object'?status:undefined
  const matches=resolved?.matches
  const excluded=resolved?.excluded
  const conflict=!!matches&&matches.length>1
  const comparing=chosen.some(index=>index>=0)
  const changed=comparing&&!matches?.some(m=>'answers' in m&&agrees(m.answers))
  const Icon=status==='idle'?BookOpen:RefreshCw
  return <div className="projectExamples" data-conflict={conflict}>
    <div className="projectExampleHead">
      <strong role="status">{matches?(conflict?l.conflict:matches.length?l.heading:l.empty):
        status==='expired'?l.expired:status==='loading'?l.loading:''}</strong>
      <button type="button" className="textLink" disabled={status==='loading'} onClick={read}>
        <Icon size={15} aria-hidden/>{status==='idle'?l.check:l.refresh}
      </button>
    </div>
    {status==='error'&&<p role="alert">{l.error}</p>}
    {!!matches?.length&&<>
      <p role="status">{changed?l.newChoice:probes.length?l.listHelp:conflict?l.warning:l.help}</p>
      {matches.map(m=><div className="projectRule" key={m.origin}>
        {'answer' in m?
          <code dir="ltr">{m.function}({JSON.stringify(q?.kind==='filename'?q.probe:'')}) → <b>{JSON.stringify(m.answer)}</b></code>:
          <div className="projectList">
            <code dir="ltr">{m.function}</code>
            {comparing&&<span data-match={agrees(m.answers)}>{agrees(m.answers)?l.agrees:l.differs}</span>}
            <ul>{probes.map((p,i)=>{
              const index=Number(m.answers[i])
              const different=chosen[i]!==-1&&chosen[i]!==index
              return <li key={p} data-diff={different}>
                <span>{l.fields[p]} {different&&<b role="img" aria-label={l.differs}>≠</b>}</span>
                {t.exampleQuestion.textSet[p].answers[index]}
              </li>
            })}</ul>
          </div>}
        <details>
          <summary>{l.evidence}</summary>
          <dl>
            <dt>{l.tests}</dt><dd>{m.examples}</dd>
            <dt>{l.source}</dt><dd><bdi dir="ltr">{m.origin}</bdi></dd>
            <dt>{l.digest}</dt><dd><bdi dir="ltr">{m.artifact}</bdi></dd>
          </dl>
        </details>
      </div>)}
    </>}
    {excluded&&<details className="ruleExcluded">
      <summary>{l.excluded} · <bdi dir="ltr">{excluded.name}</bdi> · {l.line} {excluded.line}</summary>
      <pre dir="ltr" tabIndex={0}>{excluded.text}</pre>
    </details>}
  </div>
}
