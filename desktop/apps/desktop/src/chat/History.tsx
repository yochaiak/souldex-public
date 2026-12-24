import {useDeferredValue,useEffect,useMemo,useState,type ReactNode,type RefObject} from 'react'
import {Clock3,Ellipsis,FolderCode,FolderPlus,Globe2,LockKeyhole,Network,PanelLeftClose,Pencil,Plus,Search,Trash2,X} from 'lucide-react'
import { workspaceLabels } from './workspaceLabels'
import type { Controller, Conversation } from './kinds'
import type { Voice } from './voice'
import {createHistorySearch,relatedHistory,type RelatedHit} from './historySearch'
import {HistoryTimeline} from './HistoryTimeline'
import {HistoryConnections} from './HistoryConnections'

function bucket(updated:number, t:Voice) {
  const start = new Date()
  start.setHours(0,0,0,0)
  if (updated >= start.getTime()) return t.today
  if (updated >= start.setDate(start.getDate()-1)) return t.yesterday
  if (updated >= start.setDate(start.getDate()-6)) return t.week
  return t.older
}

export function History({c,t,tools,hide,navigate,manage,forget,search,locked,navigationLocked,openProject,createProject,switchInterface,locale}:{
  locale:'he'|'en'; openProject:()=>void; createProject:()=>void; switchInterface:()=>void;
  c:Controller; t:Voice; tools?:ReactNode; hide:()=>void; navigate:(id?:string,turn?:string)=>void;
  manage:(which:'rename'|'delete', chat:Conversation)=>void; forget:()=>void;
  search:RefObject<HTMLInputElement|null>; locked:boolean; navigationLocked:boolean
}) {
  const [text,set] = useState('')
  const deferred=useDeferredValue(text)
  const pending=text!==deferred
  const p=workspaceLabels[locale]
  const [menu,show] = useState<string>()
  const [timelineId,showTimeline]=useState<string>()
  const timeline=c.chats.find(chat=>chat.id===timelineId)
  const [connectionsId,showConnections]=useState<string>()
  const connections=c.chats.find(chat=>chat.id===connectionsId)
  const query=deferred.trim()
  const searching=!!query
  // Dropping the query or replacing the visible history discards the cache.
  const exactSearch=useMemo(()=>createHistorySearch(c.chats),[c.chats,searching])
  const exact=useMemo(()=>exactSearch(query).map(hit=>({...hit,group:query?t.results:bucket(hit.chat.updated,t)})),[exactSearch,query,t])
  const [related,setRelated]=useState<{query:string,chats:Conversation[],hits:RelatedHit[],pending:boolean}>()
  useEffect(()=>{
    if(query.length<4){setRelated(undefined);return}
    const controller=new AbortController(),chats=c.chats
    setRelated({query,chats,hits:[],pending:true})
    const timer=setTimeout(()=>{
      void relatedHistory(chats,query,controller.signal).then(hits=>{
        if(!controller.signal.aborted)setRelated({query,chats,hits,pending:false})
      }).catch(()=>{if(!controller.signal.aborted)setRelated({query,chats,hits:[],pending:false})})
    },350)
    return ()=>{clearTimeout(timer);controller.abort()}
  },[query,c.chats])
  const local=related?.query===query&&related.chats===c.chats?related:undefined
  const results=useMemo(()=>{
    const seen=new Set(exact.map(result=>result.chat.id))
    const chats=new Map(c.chats.map(chat=>[chat.id,chat]))
    return [...exact,...(local?.hits??[]).flatMap(hit=>{
      const chat=chats.get(hit.chatId)
      return chat&&!seen.has(chat.id)?[{chat,snippet:hit.snippet,turn:hit.turn,group:t.relatedResults}]:[]
    })]
  },[exact,c.chats,local,t.relatedResults])
  function select(id?:string,turn?:string) {
    set('')
    navigate(id,turn)
  }
  return <div className="sdHistory" role="navigation" aria-label={t.chats}>
    <div className="sdLogoRow"><span className="sdLogo" dir="ltr">souldex.ai</span>
      <button className="sdPanelButton" onClick={hide} aria-label={t.hide} title={t.hide}><PanelLeftClose size={19}/></button>
    </div>
    <button className="sdPrimary sdNew" disabled={navigationLocked} onClick={()=>select()}>
      <Plus size={20}/>{t.newChat}
    </button>
    <div className="sdHistoryProject">
      <button onClick={openProject} disabled={locked}><FolderCode size={18}/>{p.open}</button>
      <button onClick={createProject} disabled={locked}><FolderPlus size={18}/>{p.create}</button>
    </div>
    <div className="sdSearch">
      <Search size={16}/>
      <input ref={search} dir={text?'auto':undefined} type="text" placeholder={t.search} aria-label={t.search}
        maxLength={240} value={text} onChange={event=>set(event.target.value)}
        onKeyDown={event=>{
          if (event.key==='Escape' && text) {event.preventDefault(); set('')}
          if (event.key==='Enter' && !event.nativeEvent.isComposing && results.length && !navigationLocked&&!pending) select(results[0].chat.id,results[0].turn)
        }}/>
      {text && <button aria-label={t.clearSearch} onClick={()=>{set(''); search.current?.focus()}}><X size={15}/></button>}
    </div>
    <div className="sdPast" aria-busy={pending||!!local?.pending}>
      {!results.length && <><div className="sdDate">{t.chats}</div><p>{local?.pending?t.searchingRelated:text.trim()?t.none:t.empty}</p></>}
      {results.map(({chat,snippet,turn,group},i)=><div key={chat.id}>
        {group!==results[i-1]?.group && <div className="sdDate">{group}</div>}
        <div className="sdHistoryRow" data-current={chat.id===c.active?.id}
          onBlur={e=>{ if (!e.currentTarget.contains(e.relatedTarget)) show(undefined) }}
          onKeyDown={e=>{ if (e.key==='Escape' && menu) { e.preventDefault(); show(undefined) } }}>
          {menu===chat.id ? <div className="sdManage">
            <button disabled={navigationLocked} onClick={()=>{show(undefined);showTimeline(chat.id)}}>
              <Clock3 size={14}/>{locale==='he'?'ציר זמן':'Timeline'}
            </button>
            <button disabled={navigationLocked} onClick={()=>{show(undefined);showConnections(chat.id)}}>
              <Network size={14}/>{locale==='he'?'קשרים':'Evidence connections'}
            </button>
            <button disabled={locked} onClick={()=>{show(undefined); manage('rename',chat)}}>
              <Pencil size={14}/>{t.rename}
            </button>
            {chat.id===c.active?.id&&chat.versions.some(v=>v.lesson||v.evidence||v.rejected?.length||v.report?.retained?.length)&&
              <button disabled={locked} onClick={()=>{show(undefined);forget()}}>{t.forget}</button>}
            <button className="sdDangerText" disabled={locked} onClick={()=>{show(undefined); manage('delete',chat)}}>
              <Trash2 size={14}/>{t.remove}
            </button>
          </div> :
            <button className="sdTitle" aria-current={chat.id===c.active?.id} disabled={navigationLocked||pending}
              title={chat.title} onClick={()=>select(chat.id,turn)}>
              <span>{chat.id===c.runningId&&<span className="sdActiveDot" role="status" aria-label={locale==='he'?'בעבודה':'Running'}/>}{chat.project && <FolderCode size={15} aria-label={p.overview}/>}<bdi>{chat.title || t.newChat}</bdi></span>
              {snippet && <bdi>{snippet}</bdi>}
            </button>}
          <button className="sdMore" disabled={locked} aria-expanded={menu===chat.id}
            title={t.actions} aria-label={t.actions} onClick={()=>show(menu===chat.id?undefined:chat.id)}>
            {menu===chat.id?<X size={15}/>:<Ellipsis size={17}/>}
          </button>
        </div>
      </div>)}
    </div>
    <div className="sdUtility">
      {tools}
      <div className="sdLocal">
        <LockKeyhole size={14}/>{t.local}
        <button onClick={switchInterface} disabled={c.busy} title={t.locale} aria-label={t.locale}><Globe2 size={15}/></button>
      </div>
      <details className="sdSponsor">
        <summary>{locale==='he'?'תמיכה ב־SOUL':'Sponsor SOUL'}</summary>
        <p>{locale==='he'?'תמיכה בפיתוח SOUL היא בחירה אישית. היא אינה משנה את הגישה לתוכנה.':
          'Supporting Yochai Akoka is optional. Access stays the same.'}</p>
        <label>{locale==='he'?'לפרטים, העתיקו את הכתובת לדפדפן חיצוני.':'To learn more, copy the address into your browser.'}
          <textarea readOnly dir="ltr" spellCheck={false} rows={2} value="https://github.com/sponsors/yochaiak"/>
        </label>
      </details>
    </div>
    {timeline&&<HistoryTimeline chat={timeline} locale={locale} t={t} disabled={navigationLocked}
      close={()=>{showTimeline(undefined);requestAnimationFrame(()=>search.current?.focus())}} open={turn=>{showTimeline(undefined);select(timeline.id,turn)}}/>}
    {connections&&<HistoryConnections chat={connections} locale={locale} t={t} disabled={navigationLocked}
      close={()=>{showConnections(undefined);requestAnimationFrame(()=>search.current?.focus())}} open={turn=>{showConnections(undefined);select(connections.id,turn)}}/>}
  </div>
}
