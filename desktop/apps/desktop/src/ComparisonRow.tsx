import { ChevronDown } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Locale } from './engine'
import './recallComparison.css'

export const comparisonLabels={
  en:{
    open:'Compare inputs',title:'Input comparison',loading:'Comparing saved inputs…',
    error:'Unable to compare these inputs. Reopen the task and try again.',
    goal:'Task request',changed:'Changed',same:'Unchanged',previous:'Previous',current:'Current',saved:'Saved',draft:'New draft',
    roles:{source:'Source file',test:'Primary test',regression:'Regression test',dependency:'Read-only helper'},
    first:'First difference on line',range:'The highlight spans the first difference through the last.',
    final:'Final newline',noFinal:'No final newline',single:'No line breaks',mixed:'Mixed line endings',
  },
  he:{
    open:'השוואת קלט',title:'השוואת הקלט',loading:'השוואת העותקים השמורים…',
    error:'לא ניתן להשוות את הקלט. יש לפתוח מחדש את המשימה ולנסות שוב.',
    goal:'בקשת המשימה',changed:'שונה',same:'זהה',previous:'קודם',current:'נוכחי',saved:'הגרסה השמורה',draft:'הטיוטה החדשה',
    roles:{source:'קובץ מקור',test:'בדיקה ראשית',regression:'בדיקת רגרסיה',dependency:'קובץ עזר לקריאה בלבד'},
    first:'הבדל ראשון בשורה',range:'ההדגשה מתחילה בהבדל הראשון ומסתיימת בהבדל האחרון.',
    final:'יש ירידת שורה בסוף',noFinal:'אין ירידת שורה בסוף',single:'ללא מעברי שורה',mixed:'סיומי שורות מעורבים',
  },
}
type Labels=typeof comparisonLabels[Locale]

// Bound work to two scans. The range may contain equal text between
// changes. No lines are elided and the original strings stay untouched.
function difference(a:string,b:string){
  let start=0,suffix=0,line=1
  const length=Math.min(a.length,b.length)
  while(start<length&&a[start]===b[start]){
    if(a[start]==='\n')line++
    start++
  }
  // Never place a mark boundary between a UTF-16 surrogate pair.
  if(start&&/[\ud800-\udbff]/.test(a[start-1]))start--
  while(suffix<length-start&&a[a.length-1-suffix]===b[b.length-1-suffix])suffix++
  if(suffix&&/[\udc00-\udfff]/.test(a[a.length-suffix]))suffix--
  return {start,suffix,line}
}

function endings(text:string,l:Labels){
  const modes=new Set<string>()
  for(const [eol] of text.matchAll(/\r\n|\r|\n/g)){
    modes.add(eol==='\r\n'?'CRLF':eol==='\n'?'LF':'CR')
    if(modes.size>1)return l.mixed
  }
  return modes.values().next().value??l.single
}

function Version({text,title,name,goal,start,suffix,l}:{
  text:string;title:string;name:string;goal:boolean;start:number;suffix:number;l:Labels
}){
  const box=useRef<HTMLPreElement>(null)
  useLayoutEffect(()=>{
    const pre=box.current
    const mark=pre?.querySelector('mark')
    if(pre&&mark)pre.scrollTop=Math.max(0,mark.offsetTop-40)
  },[text,start])
  const end=text.length-suffix
  return <div className="comparisonVersion">
    <strong>{title}</strong>
    <pre ref={box} tabIndex={0} dir={goal?'auto':'ltr'} aria-label={title+' · '+name}>
      {text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}
    </pre>
    {!goal&&<small>
      <bdi>{endings(text,l)}</bdi> · {/[\r\n]$/.test(text)?l.final:l.noFinal}
      {text.startsWith('\uFEFF')&&' · BOM'}
    </small>}
  </div>
}

export function ComparisonRow({name,role,previous,current,l,goal=false,staged=false}:{
  name:string;role?:string;previous:string;current:string;l:Labels;goal?:boolean;staged?:boolean
}){
  const [expanded,setExpanded]=useState(false)
  const row=useRef<HTMLDetailsElement>(null)
  const range=useMemo(()=>difference(previous,current),[previous,current])
  useLayoutEffect(()=>{
    if(!staged||!expanded)return
    const node=row.current
    const footer=node?.closest('dialog')?.querySelector('.shell>footer')
    if(node&&footer&&node.getBoundingClientRect().bottom>footer.getBoundingClientRect().top){
      node.scrollIntoView({block:'start'})
    }
  },[expanded,staged])
  return <details ref={row} className={goal?'comparisonRow comparisonGoal':'comparisonRow'}
    onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>
      <span>
        {role&&<small>{role}</small>}
        <bdi dir={goal?'auto':'ltr'}>{name}</bdi>
        <small>{l.first} {range.line}</small>
      </span>
      <strong>{l.changed}</strong><ChevronDown size={15} aria-hidden/>
    </summary>
    {expanded&&<div className="comparisonPair">
      <Version {...range} l={l} title={staged?l.saved:l.previous} name={name} goal={goal} text={previous}/>
      <Version {...range} l={l} title={staged?l.draft:l.current} name={name} goal={goal} text={current}/>
      <small>{l.range}</small>
    </div>}
  </details>
}
