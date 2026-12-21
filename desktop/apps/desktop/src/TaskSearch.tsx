import { useEffect, useRef, useState } from 'react'
import { FileCode2, Search } from 'lucide-react'
import { words as localized, type Copy } from './copy'
import type { Task } from './engine'
import { PageButtons, PageNotice, useHistoryPage, type PageResult } from './HistoryPage'

type Props={
  tasks:Task[]
  t:Copy
  choose:(id:string)=>void
  more?:boolean
  pageTasks?:(params:{before?:string;query?:string})=>Promise<PageResult<Task>|undefined>
}

export function TaskSearch({tasks,t,choose,more,pageTasks}:Props) {
  const input=useRef<HTMLInputElement>(null)
  const page=useHistoryPage(tasks,more,pageTasks)
  const term=page.query
  const locale=t===localized('he')?'he':'en'
  const [highlight,setHighlight]=useState<string>()
  const words=term.trim().toLowerCase().split(/\s+/u)
  const matches=page.remote?page.rows:tasks.filter(task=>{
    const label=[task.title,task.id,task.project,task.target||'invoice.ts',task.test_name||'',task.regression_name||'',
      ...(task.dependencies??[]),task.state,localized('he').states[task.state],
      localized('en').states[task.state]].join(' ').toLowerCase()
    return words.every(word=>label.includes(word))
  })
  const current=matches.find(task=>task.id===highlight)??matches[0]
  function moved(){
    setHighlight(undefined)
    input.current?.focus()
  }
  useEffect(()=>{input.current?.focus()},[])
  useEffect(()=>{
    if(current)document.getElementById('hit-'+current.id)?.scrollIntoView({block:'nearest'})
  },[current?.id])
  return <div className="taskSearch">
    <label className="row">
      <Search size={17} aria-hidden/>
      <input type="search" placeholder={t.findPlaceholder} aria-label={t.findTask} role="combobox"
        aria-controls="taskMatches" aria-expanded="true" aria-autocomplete="list"
        aria-activedescendant={current?'hit-'+current.id:undefined} autoComplete="off"
        aria-invalid={page.tooLong||undefined} aria-keyshortcuts={more?'PageUp PageDown':undefined}
        value={term} ref={input} dir="auto" onChange={e=>{page.search(e.target.value);setHighlight(undefined)}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return
          if(e.key==='PageUp' && page.number>1){e.preventDefault();page.newer();moved();return}
          if(!current||page.blocked)return
          if(e.key==='PageDown' && page.canAdvance){e.preventDefault();page.older();moved();return}
          if(e.key==='Enter'){e.preventDefault();choose(current.id)}
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault()
            const next=(matches.indexOf(current)+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length
            setHighlight(matches[next].id)
          }
        }}/>
    </label>
    <PageNotice page={page} locale={locale}/>
    <div className="taskResults" role="listbox" id="taskMatches" aria-label={t.recent} aria-busy={page.loading||page.refreshing}>
      {matches.map(task=><button key={task.id} role="option" id={'hit-'+task.id}
        aria-selected={task.id===current?.id} tabIndex={-1} disabled={page.blocked} onClick={()=>choose(task.id)}>
        <FileCode2 size={17}/>
        <span><bdi>{task.title}</bdi><small>{task.tree&&t.editableFile+' '}<bdi dir="ltr">{task.target||'invoice.ts'}</bdi> · {task.no_model&&t.noInference+' · '}{t.states[task.state]}</small>
          {task.tree&&<small className="folderMatch">{t.primaryTest} <bdi dir="ltr">{task.test_name}</bdi>
            {task.regression_name&&<> · {t.regressionTest} <bdi dir="ltr">{task.regression_name}</bdi></>}
            {!!task.dependencies?.length&&<> · {t.dependencies} <bdi dir="ltr">{task.dependencies.join(', ')}</bdi></>}
          </small>}
        </span>
      </button>)}
    </div>
    {!current&&!page.blocked&&<p role="status">{tasks.length?t.noMatches:t.empty}</p>}
    <PageButtons page={page} locale={locale} kind="tasks" onMove={moved}/>
  </div>
}
