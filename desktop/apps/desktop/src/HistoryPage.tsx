import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { Locale } from './engine'
import './historyPage.css'

export type Filter = 'all'|'notes'|'verified'
export type PageRequest = {before?:string;query?:string;filter?:Filter}
export type PageResult<T> = {rows:T[];more:boolean}
type Fetch<T> = (args:PageRequest)=>Promise<PageResult<T>|undefined>
type Selection = {query:string;filter:Filter;cursors:string[]}
type Response<T> = {selection:Selection;fetch:Fetch<T>;snapshot:T[];page?:PageResult<T>}

const labels = {
  en:{
    older:'Older', newer:'Newer', olderTasks:'Older tasks', newerTasks:'Newer tasks',
    olderMemory:'Older records', newerMemory:'Newer records', page:'Page',
    long:'Use a shorter search of up to 512 UTF-8 bytes.', loading:'Loading results…',
    failed:'Could not load these results.', retry:'Try again',
  },
  he:{
    older:'ישנות', newer:'חדשות', olderTasks:'משימות ישנות יותר', newerTasks:'משימות חדשות יותר',
    olderMemory:'רשומות ישנות יותר', newerMemory:'רשומות חדשות יותר', page:'עמוד',
    long:'יש לקצר את החיפוש לעד 512 בתים בקידוד UTF-8.', loading:'טעינת תוצאות…',
    failed:'לא ניתן לטעון את התוצאות.', retry:'ניסיון חוזר',
  },
}

export function useHistoryPage<T extends {id:string}>(snapshot:T[],more=false,fetch?:Fetch<T>) {
  const [selection,setSelection]=useState<Selection>({query:'',filter:'all',cursors:[]})
  const [response,setResponse]=useState<Response<T>>()
  const {query,filter,cursors}=selection
  const before=more?cursors.at(-1):undefined
  const needle=query.trim()
  const tooLong=more && new TextEncoder().encode(query).length>512
  const remote=more && !!(before || needle || tooLong || filter!=='all')
  const matched=response && response.selection===selection && response.fetch===fetch ? response : undefined

  // A new search or cursor hides the previous page synchronously. An ordinary
  // poll of the same page can leave details open until the refresh settles.
  useEffect(()=>{
    if(!remote || !fetch || tooLong){
      setResponse(undefined)
      if(!more && cursors.length)setSelection(s=>({...s,cursors:[]}))
      return
    }
    if(matched?.snapshot===snapshot)return
    let live=true
    const timer=setTimeout(async()=>{
      const args:PageRequest={}
      if(before)args.before=before
      if(needle)args.query=needle
      if(filter!=='all')args.filter=filter
      let page:PageResult<T>|undefined
      try {page=await fetch(args)} catch {page=undefined}
      if(!live)return
      // Forgetting the last item on a page can remove that page entirely.
      if(page && !page.rows.length && before) {
        setSelection(s=>s===selection?{...s,cursors:s.cursors.slice(0,-1)}:s)
        return
      }
      setResponse({selection,fetch,snapshot,page})
    },needle && !before && !matched ? 100 : 0)
    return ()=>{live=false;clearTimeout(timer)}
  },[snapshot,more,fetch,selection,remote,tooLong,before,needle,filter,cursors.length,matched])

  const loading=remote && !tooLong && !!fetch && !matched
  const refreshing=remote && !!matched && matched.snapshot!==snapshot
  const failed=remote && !tooLong && (!fetch || !!matched && !matched.page)
  const rows=remote ? matched?.page?.rows??[] : snapshot
  const last=rows.at(-1)?.id
  const canAdvance=!!fetch && !!last && !cursors.includes(last) && (remote?matched?.page?.more:more)===true
  const blocked=loading || refreshing || failed || tooLong
  function older(){
    if(canAdvance && last && !blocked)setSelection({...selection,cursors:[...cursors,last]})
  }
  function newer(){
    if(before)setSelection({...selection,cursors:cursors.slice(0,-1)})
  }
  return {
    query,filter,rows,remote,loading,refreshing,failed,tooLong,blocked,
    search:(next:string)=>setSelection({query:next,filter,cursors:[]}),
    select:(next:Filter)=>setSelection({query,filter:next,cursors:[]}),
    clear:()=>setSelection({query:'',filter:'all',cursors:[]}),
    retry:()=>setSelection({...selection}),
    number:before?cursors.length+1:1,canAdvance,older,newer,
  }
}

type Controls = ReturnType<typeof useHistoryPage>

export function PageNotice({page,locale}:{page:Controls;locale:Locale}) {
  const l=labels[locale]
  if(page.tooLong)return <p role="alert" className="pageNotice">{l.long}</p>
  if(page.failed)return <div role="alert" className="pageNotice">
    <span>{l.failed}</span>
    <button type="button" className="textLink" onClick={page.retry}>
      <RefreshCw size={13} aria-hidden/>{l.retry}
    </button>
  </div>
  return page.loading?<p role="status" className="pageNotice">{l.loading}</p>:null
}

export function PageButtons({page,locale,kind,onMove}:{
  page:Controls;locale:Locale;kind:'tasks'|'memory';onMove?:()=>void
}) {
  if(page.number===1 && !page.canAdvance)return null
  const l=labels[locale]
  return <div className="historyPager">
    <button type="button" disabled={page.number===1} onClick={()=>{page.newer();onMove?.()}}
      aria-label={kind==='tasks'?l.newerTasks:l.newerMemory}>
      <ChevronLeft size={14} aria-hidden/>{l.newer}
    </button>
    <span role="status">{l.page} {page.number}</span>
    <button type="button" disabled={!page.canAdvance||page.blocked} onClick={()=>{page.older();onMove?.()}}
      aria-label={kind==='tasks'?l.olderTasks:l.olderMemory}>
      {l.older}<ChevronRight size={14} aria-hidden/>
    </button>
  </div>
}
