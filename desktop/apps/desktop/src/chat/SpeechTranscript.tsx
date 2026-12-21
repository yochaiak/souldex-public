import {useState} from 'react'
import type {Locale} from './kinds'
import {CopyButton} from './Markdown'
import {ReadAloud} from './ReadAloud'
import {parseStamp,stamp,type RecordingText,type SpeechCue} from './recordingDraft'
import './speechTranscript.css'

export type {SpeechCue,RecordingText,TranscriptMode} from './recordingDraft'

function Timeline({cues,locale}:{cues:SpeechCue[],locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const [phrase,find]=useState('')
  const [offset,seek]=useState('')
  const [notice,announce]=useState('')
  const [index,select]=useState(0)
  const query=phrase.trim().normalize().toLowerCase()
  const matches=query?cues.filter(c=>c.text.normalize().toLowerCase().includes(query)):cues
  const current=matches[index]
  const go=()=>{
    const ms=parseStamp(offset)
    if(ms===undefined){
      announce(t('Enter minutes and seconds, for example 02:15.','הזינו דקות ושניות, למשל 02:15.'))
      return
    }
    const next=cues.findIndex(c=>c.endMs>ms)
    if(next<0){
      announce(t('No passage at or after this time.','אין קטע בזמן הזה או אחריו.'))
      return
    }
    find('');select(next)
    announce(ms<cues[next].startMs?t('Showing the next passage after this time.','מוצג הקטע הבא אחרי הזמן שבחרתם.'):'')
  }
  const search=t('Find text','חיפוש בתמלול')
  const jump=t('Go to time','מעבר לזמן')
  return <>
    <p>{t('Times are estimates. Read aloud uses a system voice.',
      'הזמנים משוערים. ההקראה משתמשת בקול של מערכת ההפעלה.')}</p>
    <div className="sdCueTools">
      <input type="search" dir={phrase?'auto':locale==='he'?'rtl':'ltr'} value={phrase} aria-label={search} placeholder={search}
        onChange={e=>{find(e.target.value);select(0);announce('')}}/>
      <form onSubmit={e=>{e.preventDefault();go()}}>
        <input type="text" aria-label={jump} value={offset} dir="ltr" placeholder="mm:ss"
          maxLength={9} onChange={e=>{seek(e.target.value);announce('')}}/>
        <button type="submit">{jump}</button>
      </form>
    </div>
    {notice&&<p role="status">{notice}</p>}
    {!current?<p role="status">{t('No matching passage.','לא נמצאו קטעים מתאימים.')}</p>:<>
      <div className="sdCueMove">
        <button type="button" disabled={!index} onClick={()=>{select(index-1);announce('')}}>
          {t('Previous','הקודם')}</button>
        <bdi dir="ltr">{index+1} / {matches.length}</bdi>
        <button type="button" disabled={index+1===matches.length} onClick={()=>{select(index+1);announce('')}}>
          {t('Next','הבא')}</button>
      </div>
      <div className="sdCuePassage" aria-live="polite" aria-atomic="true">
        <bdi dir="ltr">{stamp(current.startMs)} – {stamp(current.endMs)}</bdi>
        <div dir="auto">{current.text}</div>
      </div>
      <div className="sdCueTools" key={current.startMs}>
        <ReadAloud text={current.text} locale={locale}/>
        <CopyButton text={current.text} label={t('Copy passage','העתקת הקטע')} locale={locale} showLabel/>
      </div>
    </>}
    <CopyButton text={()=>cues.map(c=>'['+stamp(c.startMs)+' – '+stamp(c.endMs)+'] '+c.text).join('\n')}
      label={t('Copy all with times','העתקת התמלול המלא עם זמנים')} locale={locale} showLabel/>
  </>
}

export function SpeechTranscript({recording,locale}:{recording:RecordingText,locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const [timed,toggle]=useState(false)
  const {text,cues}=recording
  if(!text)return <p role="status">{t('No speech recognized.','לא זוהה דיבור.')}</p>
  const label=t('Transcript','תמלול')
  return <section className="sdTranscript" aria-label={label}>
    <div className="sdCueTools">
      {cues?.length?<button type="button" onClick={()=>toggle(!timed)}>
        {timed?t('Show full text','הצגת הטקסט המלא'):t('Browse by time','עיון לפי זמן')}
      </button>:<small>{t('Times unavailable.','זמני הקטעים אינם זמינים.')}</small>}
      <CopyButton text={text} label={t('Copy full text','העתקת הטקסט המלא')} locale={locale} showLabel/>
    </div>
    {timed&&cues?.length?<Timeline cues={cues} locale={locale}/>:
      <textarea aria-label={label} dir="auto" readOnly value={text}/>}
  </section>
}
