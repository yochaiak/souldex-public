import {Background} from './Background'
import {useCallback,useEffect,useRef,useState} from 'react'
import {Trash2,Share2,BookOpen,LockKeyhole} from 'lucide-react'
import type {Controller,Locale} from './kinds'
import {studio,uid} from './tools'
import {setTransfer,sharedRepairs,transferSettings} from './soulTransfer'
import {notifyLibraryChanged} from './libraryAnswer'
import './library.css'

type Note={id:string,title:string,body:string,owner:string,readers:string[],created:number}
const normalize=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
export function libraryQuery(text:string){
  const match=/^(?:(?:please )?(?:open|show|search) (?:my |the )?(?:knowledge library|project memory|project notes)|(?:פתח|הצג|חפש) (?:ב?ספריית הידע|ב?זיכרון הפרויקט|ב?הערות הפרויקט))(?: (?:for |את )?(.{1,160}?))?[?.! ]*$/iu.exec(text.trim())
  return match?match[1]??'':undefined
}
export function Library({c,locale,initial}:{c:Controller,locale:Locale,initial:string}){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const owner=c.active?.id
  const [notes,list]=useState<Note[]>([]),[pending,busy]=useState(false),[error,fail]=useState('')
  const [query,filter]=useState(initial),[title,label]=useState(''),[body,write]=useState('')
  const [opened,share]=useState(''),[peer,choose]=useState('')
  const [settings,configure]=useState(transferSettings)
  const [remove,confirm]=useState('')
  const seq=useRef(0)
  const refresh=useCallback(async()=>{
    const run=++seq.current
    if(!owner)return
    try{
      const data=await studio<Note[]>({op:'library_list',owner})
      if(run===seq.current)list(data)
    }catch{if(run===seq.current){list([]);fail(locale==='he'?'ספריית הידע אינה זמינה':'Library unavailable')}}
  },[owner,locale])
  useEffect(()=>{
    const sync=()=>{list([]);configure(transferSettings());void refresh()}
    const changed=(event:StorageEvent)=>{if(event.key?.startsWith('souldex.'))sync()}
    window.addEventListener('storage',changed)
    window.addEventListener('focus',sync)
    sync()
    return ()=>{seq.current++;window.removeEventListener('focus',sync);window.removeEventListener('storage',changed)}
  },[refresh])
  async function change(op:string,note:string,extra:object={}){
    if(!owner||pending)return
    busy(true);fail('')
    try{
      await studio({op:'library_'+op,owner,note,...extra})
      if(op==='add'){label('');write('');filter('')}
      share('');choose('');confirm('');list([])
      notifyLibraryChanged()
      await refresh()
    }catch{fail(t('Could not save this change. Check the note size and access.','השינוי לא נשמר. בדקו את גודל ההערה ואת ההרשאות.'))}
    finally{busy(false)}
  }
  const sorted=c.chats.filter(a=>a.id!==owner)
  const terms=normalize(query).split(/\s+/u)
  const filtered=notes.filter(n=>terms.every(term=>normalize(n.title+' '+n.body).includes(term)))
  const name=(id:string)=>c.chats.find(a=>a.id===id)?.title||t('Saved conversation','שיחה שמורה')
  const records=c.active?sharedRepairs(c.chats,c.active,c.model,settings):[]
  const update=(change:typeof settings)=>{setTransfer(change);configure(change);confirm('')}
  return <div className="sdLibrary">
    <section>
      <strong>SOUL</strong>
      <label className="sdLibraryRow"><input type="checkbox" checked={settings.enabled}
        onChange={e=>update({...settings,enabled:e.target.checked})}/>
        {t('Use verified repair strategies across projects','שימוש בשיטות תיקון מאומתות בין פרויקטים')}</label>
      <p>{t('Only checked repair outcomes transfer. Documents and notes stay separate.',
        'רק תוצאות תיקון שנבדקו עוברות בין פרויקטים. המסמכים וההערות נשמרים בנפרד.')}</p>
      {owner&&<p>{t('Eligible outcomes for this project','תוצאות מתאימות לפרויקט זה')} · {records.length}
        {records.length>0&&<> · {records.filter(r=>r.status==='passed').length} {t('passed','עברו')}</>}</p>}
      <button className="sdDangerText" onClick={()=>remove==='reset'?update({...settings,since:Date.now()}):confirm('reset')}>
        {remove==='reset'?t('Confirm reset across projects','אישור איפוס בין הפרויקטים'):t('Reset shared learning','איפוס הלמידה המשותפת')}</button>
    </section>
    <Background c={c} locale={locale}/>
    {!owner?<p>{t('Open a conversation to save and share notes.','פתחו שיחה כדי לשמור ולשתף הערות.')}</p>:<>
      <section>
        <strong><LockKeyhole size={15}/>{t('Private project notes','הערות פרטיות לפרויקט')}</strong>
        <p dir="auto">{name(owner)}</p>
        <form onSubmit={e=>{e.preventDefault();void change('add',uid(),{title,body})}}>
          <input data-focus required maxLength={64} value={title} dir="auto" onChange={e=>label(e.target.value)}
            placeholder={t('Title','כותרת')} aria-label={t('Note title','כותרת ההערה')}/>
          <textarea value={body} maxLength={1024} rows={3} required dir="auto" onChange={e=>write(e.target.value)}
            placeholder={t('A decision, definition or project fact','החלטה, הגדרה או עובדה מהפרויקט')} aria-label={t('Note','הערה')}/>
          <button className="sdPrimary" disabled={pending||!body.trim()||!title.trim()}>{t('Save privately','שמירה פרטית')}</button>
        </form>
      </section>
      <section>
        <strong><BookOpen size={16}/>{t('Available notes','הערות זמינות')} · {filtered.length}</strong>
        <p>{t('Ask “According to my project notes, …” in chat to use currently authorized notes. Answers stay linked to their sources and expire if access is revoked.',
          'שאלו בשיחה ״לפי הערות הפרויקט, …״ כדי להשתמש בהערות המורשות כעת. התשובות נשארות מקושרות למקורות ופגות אם הגישה מבוטלת.')}</p>
        <input type="search" value={query} onChange={e=>filter(e.target.value)} placeholder={t('Search notes','חיפוש הערות')}
          dir="auto" aria-label={t('Search notes','חיפוש הערות')}/>
        {filtered.map(n=><article key={n.id}>
          <strong dir="auto">{n.title}</strong>
          <small><bdi>{n.owner===owner?t('This conversation','השיחה הזו'):name(n.owner)}</bdi> · {new Date(n.created*1000).toLocaleDateString(locale)}</small>
          <p dir="auto">{n.body}</p>
          {n.owner===owner&&<>
            <div className="sdLibraryRow">
              <button disabled={pending} onClick={()=>{share(opened===n.id?'':n.id);choose('')}}><Share2 size={14}/>{t('Access','גישה')} · {n.readers.length}</button>
              <button disabled={pending} className="sdDangerText" onClick={()=>remove===n.id?void change('delete',n.id):confirm(n.id)}><Trash2 size={14}/>
                {remove===n.id?t('Confirm deletion','אישור מחיקה'):t('Delete','מחיקה')}</button>
            </div>
            {opened===n.id&&<div>
              {n.readers.map(id=><div key={id} className="sdLibraryRow"><bdi>{name(id)}</bdi>
                <button disabled={pending} onClick={()=>void change('revoke',n.id,{reader:id})}>{t('Revoke','ביטול גישה')}</button></div>)}
              <select value={peer} onChange={e=>choose(e.target.value)} aria-label={t('Recipient','שיחה מקבלת')}>
                <option value="">{t('Choose a conversation','בחירת שיחה')}</option>
                {sorted.filter(a=>!n.readers.includes(a.id)).map(a=><option key={a.id} value={a.id}>{name(a.id)} · {a.id.slice(-6)}</option>)}
              </select>
              <button disabled={pending||!peer} onClick={()=>void change('grant',n.id,{reader:peer})}>{t('Grant read access','מתן גישה לקריאה')}</button>
            </div>}
          </>}
        </article>)}
      </section>
    </>}
    {error&&<p role="alert">{error}</p>}
  </div>
}
