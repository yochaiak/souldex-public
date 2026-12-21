import {useMemo,useState} from 'react'
import type {Conversation,Locale} from './kinds'
import type {Voice} from './voice'
import {Modal} from './ChatControls'
import {findTimeline,timelineEvents,timelineEvidence,timelineStatus} from './timelineRecords'
import './historyTimeline.css'

export function HistoryTimeline({chat,locale,t,close,open,disabled}:{chat:Conversation,locale:Locale,t:Voice,close:()=>void,open:(turn:string)=>void,disabled:boolean}){
  const he=locale==='he'
  const [query,search]=useState('')
  const [visible,showMore]=useState(60)
  const events=useMemo(()=>timelineEvents(chat),[chat])
  const shown=useMemo(()=>findTimeline(events,query,locale).reverse(),[events,query,locale])
  const dates=new Intl.DateTimeFormat(he?'he-IL':'en',{dateStyle:'medium',timeStyle:'short'})
  return <Modal t={t} close={close} title={he?'ציר הזמן של השיחה':'Conversation timeline'} kind="sdTimeline">
    <p className="sdTimelineTitle" dir="auto">{chat.title}</p>
    <input className="sdTimelineSearch" type="search" dir="auto" value={query} maxLength={240}
      aria-label={he?'חיפוש בציר הזמן':'Search timeline'} placeholder={he?'חיפוש בציר הזמן':'Search timeline'}
      onChange={event=>{search(event.target.value);showMore(60)}}/>
    {!shown.length?<p>{query?(he?'לא נמצאו אירועים מתאימים.':'No matching turns.'):(he?'עדיין אין פעולות בשיחה.':'No recorded turns yet.')}</p>:
      <ol className="sdTimelineList">
        {shown.slice(0,visible).map(event=><li key={event.turn}>
          <button type="button" className="sdTimelineRow" disabled={disabled} onClick={()=>open(event.turn)}>
            <span className="sdTimelineMeta"><bdi data-status={event.status}>{timelineStatus(event.status,locale)}</bdi>
              {event.time!==undefined&&<time dateTime={new Date(event.time).toISOString()}>{dates.format(event.time)}</time>}</span>
            <span className="sdTimelineObjective" dir="auto">{event.objective.slice(0,280).replace(/[\ud800-\udbff]$/u,'')||t.newChat}</span>
            {event.evidence.length>0&&<span className="sdTimelineEvidence">{event.evidence.map((item,i)=><bdi key={i}>{timelineEvidence(item,locale)}</bdi>)}</span>}
          </button>
        </li>)}
      </ol>}
    {shown.length>visible&&<button type="button" className="sdTimelineMore" onClick={()=>showMore(count=>count+60)}>{he?'הצגת פעולות נוספות':'Show more turns'}</button>}
  </Modal>
}
