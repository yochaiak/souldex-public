import {useMemo,useState} from 'react'
import type {Conversation,Locale} from './kinds'
import type {Voice} from './voice'
import {Modal} from './ChatControls'
import {connectionLabel,conversationConnections,findConnections,type Connection,type EvidenceOrigin} from './evidenceConnections'
import './historyConnections.css'

function location(origin:EvidenceOrigin,locale:Locale){
  const he=locale==='he'
  if(origin.kind==='web'){
    return origin.retrievedAt?`${he?'נשמר ב־':'Retrieved '}${new Date(origin.retrievedAt).toLocaleDateString(he?'he-IL':'en')}`:he?'מקור מהאינטרנט':'Web source'
  }
  if(origin.kind==='document')return (origin.format==='pdf'?(he?'עמוד':'Page'):(he?'פסקה':'Paragraph'))+
    ' '+origin.section+(origin.ocr?' · OCR':'')
  return he?'טקסט מצורף':'Text attachment'
}

function ConnectionCard({connection,locale,open,disabled}:{connection:Connection,locale:Locale,open:(turn:string)=>void,disabled:boolean}){
  const he=locale==='he', [expanded,show]=useState(false)
  const rows=expanded?connection.witnesses:connection.witnesses.slice(0,4)
  return <article className="sdConnectionCard">
    <h3 dir="auto">{connection.subject.label}</h3>
    <div className="sdConnectionType"><span>{connectionLabel(connection,locale)}</span>
      {connection.target&&<strong dir="auto">{connection.target.label}</strong>}
      {connection.kind==='measurement'&&(connection.unit||connection.noun)&&<bdi>{connection.unit??connection.noun}</bdi>}
    </div>
    {connection.different&&<p className="sdConnectionDifference">{he?'ערכים מתועדים שונים':'Different recorded values'}</p>}
    <div className="sdConnectionWitnesses">
      {rows.map((w,index)=><button type="button" disabled={disabled} key={w.origin.key+'-'+w.start+'-'+index}
        className="sdConnectionWitness" onClick={()=>open(w.origin.turn)}>
        {connection.kind==='measurement'&&<bdi className="sdConnectionValue" dir="ltr">{w.value}</bdi>}
        <span dir="auto" className="sdConnectionQuote">{w.quote}</span>
        <small><bdi>{w.origin.name}</bdi> · {location(w.origin,locale)}</small>
      </button>)}
    </div>
    {connection.witnesses.length>4&&<button type="button" className="sdConnectionMore" onClick={()=>show(!expanded)}>
      {expanded?(he?'הצגת פחות מקורות':'Show fewer sources'):(he?'כל המקורות לקשר':'All sources for this connection')+' ('+connection.witnesses.length+')'}
    </button>}
  </article>
}

export function HistoryConnections({chat,locale,t,close,open,disabled}:{chat:Conversation,locale:Locale,t:Voice,
  close:()=>void,open:(turn:string)=>void,disabled:boolean}){
  const he=locale==='he', [query,search]=useState(''),[visible,more]=useState(24)
  const graph=useMemo(()=>conversationConnections(chat),[chat])
  const results=useMemo(()=>findConnections(graph,query,locale),[graph,query,locale])
  return <Modal t={t} close={close} title={he?'קשרים במקורות':'Evidence connections'} kind="sdConnections">
    <p className="sdConnectionsIntro" dir="auto">{chat.title}</p>
    <p>{he?'אמירות ומדידות שנמצאו במקורות שנשמרו בשיחה. בחירת ציטוט תפתח את ההודעה המקורית.':
      'Recorded statements and measurements from this conversation’s saved sources. Select a quotation to open its original turn.'}</p>
    <div className="sdConnectionsCoverage"><bdi>{graph.entities.length}</bdi> {he?'ישויות':'entities'} · <bdi>{graph.examined}</bdi> {he?'קטעי מקור שנבדקו':'source sections examined'}</div>
    {graph.limited&&<p className="sdConnectionsCoverage">{he?'החיפוש הגיע למגבלת הסריקה המקומית. מקורות מוקדמים או ארוכים עשויים להיות חסרים.':
      'The local scan reached its limit. Earlier or longer sources may be missing.'}</p>}
    <input type="search" className="sdTimelineSearch" dir="auto" value={query} maxLength={240}
      placeholder={he?'חיפוש ישות, קשר או מקור':'Search an entity, connection or source'} aria-label={he?'חיפוש קשרים':'Search connections'}
      onChange={event=>{search(event.target.value);more(24)}}/>
    {!results.length?<p>{query?(he?'לא נמצאו קשרים מתאימים.':'No matching connections.'):
      (he?'לא נמצאו אמירות מתאימות במקורות שנשמרו.':'No eligible source statements found.')}</p>:
      <div className="sdConnectionList">{results.slice(0,visible).map(connection=><ConnectionCard key={connection.id}
        connection={connection} locale={locale} open={open} disabled={disabled}/>)}</div>}
    {results.length>visible&&<button type="button" className="sdConnectionMore" onClick={()=>more(count=>count+24)}>{he?'הצגת קשרים נוספים':'Show more connections'}</button>}
  </Modal>
}
