import {useState} from 'react'
import {Archive,Check,FileClock,FolderOpen,Save,Trash2} from 'lucide-react'
import type {DraftController} from './useLocalDraft'
import type {Locale} from './engine'
import './localDraft.css'

export const draftLabels={
  en:{
    title:'Local draft',short:'Draft',saved:'Saved',available:'Draft available',pending:'Unsaved changes',
    guard:'The window could not update its close protection. Save your work and try again.',
    detached:'The source task has changed. Restore the text and files as a separate draft? The old link and submission ID will be removed.',
    detach:'Restore without source link',
    notice:'Save one copy of your text, attached files and model setting in this project on this Mac. It stays here until you replace or delete it.',
    closing:'You have unsaved work. Save or discard it before closing the window.',
    elsewhere:'Another project has an unsaved draft.',visit:'Open that project',
    save:'Save draft',replace:'Replace saved draft',restore:'Restore draft',remove:'Delete saved draft',
    discard:'Discard unsaved draft',keep:'Keep editing',refresh:'Refresh',
    empty:'No draft saved in this project.',ready:'Saved on this Mac',loading:'Checking saved draft…',
    replaceSave:'Replace the saved copy with your current work? The previous copy will be lost.',
    replaceInput:'Replace your unsaved text and attachments with the saved copy?',
    erase:'Delete the saved copy from this project? Your current text and files will stay in the composer.',
    clear:'Discard your unsaved text and attachments? Any saved copy will stay on this Mac.',
    confirm:'Confirm replacement',confirmDelete:'Confirm deletion',confirmDiscard:'Confirm discard',
    error:'The draft could not be verified or the operation did not finish. Your current work is unchanged. Refresh to check the saved copy.',
    privacy:'Restoring copies files into the composer. It never starts a task.',
    back:'Back',wait:'Working…',
  },
  he:{
    title:'טיוטה מקומית',short:'טיוטה',saved:'נשמרה',available:'יש טיוטה שמורה',pending:'שינויים שלא נשמרו',
    guard:'עדכון ההגנה מפני סגירת החלון נכשל. כדאי לשמור ולנסות שוב.',
    detached:'משימת המקור השתנתה. לשחזר את הטקסט והקבצים כטיוטה נפרדת? הקישור והמזהה של הבקשה הקודמת יוסרו.',
    detach:'שחזור ללא קישור למקור',
    notice:'אפשר לשמור בפרויקט הזה עותק אחד של הטקסט, הקבצים המצורפים ובחירת המודל. העותק יישאר במק הזה עד להחלפה או למחיקה.',
    closing:'יש שינויים שלא נשמרו. לפני סגירת החלון אפשר לשמור אותם או לוותר עליהם.',
    elsewhere:'בפרויקט אחר יש טיוטה שלא נשמרה.',visit:'פתיחת הפרויקט האחר',
    save:'שמירת טיוטה',replace:'החלפת הטיוטה השמורה',restore:'שחזור טיוטה',remove:'מחיקת הטיוטה השמורה',
    discard:'ויתור על הטיוטה שלא נשמרה',keep:'המשך עריכה',refresh:'רענון',
    empty:'אין טיוטה שמורה בפרויקט הזה.',ready:'נשמרה במק הזה',loading:'בודק אם יש טיוטה שמורה…',
    replaceSave:'להחליף את העותק השמור בתוכן הנוכחי? העותק הקודם יימחק.',
    replaceInput:'להחליף את הטקסט והקבצים שלא נשמרו בעותק השמור?',
    erase:'למחוק את העותק השמור מהפרויקט? הטקסט והקבצים שבעריכה יישארו במקומם.',
    clear:'לוותר על הטקסט והקבצים שלא נשמרו? אם יש עותק שמור, הוא יישאר במק.',
    confirm:'אישור החלפה',confirmDelete:'אישור מחיקה',confirmDiscard:'אישור ויתור',
    error:'לא ניתן לאמת את הטיוטה או להשלים את הפעולה. התוכן שבעריכה נשמר בחלון. יש לרענן כדי לבדוק את העותק המקומי.',
    privacy:'השחזור מעתיק את הקבצים לאזור העריכה בלי להריץ משימה.',
    back:'חזרה',wait:'הפעולה מתבצעת…',
  },
}

type Props={locale:Locale;controller:DraftController}
export function DraftButton({locale,controller:c,open,disabled}:Props&{open:()=>void;disabled:boolean}){
  const l=draftLabels[locale]
  const available=!!c.info?.token
  const description=c.guardFailed?l.guard:c.dirty?l.pending:c.savedToken?l.saved:available?l.available:l.title
  const Icon=c.savedToken?Check:available?FileClock:Archive
  return <button type="button" className="localDraftButton" disabled={disabled} onClick={open}
    aria-label={l.title} aria-description={description} aria-keyshortcuts="Meta+S Control+S"
    aria-haspopup="dialog" title={l.title+' · ⌘S'+(description!==l.title?' · '+description:'')}
    data-dirty={c.dirty} data-available={available}>
    <Icon size={16} aria-hidden/><span>{c.savedToken?l.saved:available&&!c.dirty?l.available:l.short}</span>
  </button>
}

export function LocalDraft({locale,controller:c,project,closing,visit,close}:Props&{
  project:string;closing:boolean;visit?:()=>void;close:()=>void
}){
  const l=draftLabels[locale]
  const [confirm,setConfirm]=useState<'save'|'restore'|'delete'|'discard'>()
  const saved=!!c.info?.token
  const submit=(action:NonNullable<typeof confirm>)=>{setConfirm(undefined);void c.act(action)}
  const prompt=confirm==='delete'?l.erase:confirm==='discard'?l.clear:confirm==='restore'?l.replaceInput:l.replaceSave
  const action=confirm==='delete'?l.confirmDelete:confirm==='discard'?l.confirmDiscard:l.confirm
  return <div className="localDraft" aria-busy={!!c.pending}>
    <div className="draftProject"><FolderOpen size={17} aria-hidden/><bdi>{project}</bdi></div>
    {closing&&c.dirty&&<p className="draftWarning">{l.closing}</p>}
    {c.guardFailed&&<p role="alert">{l.guard} <button className="textLink" type="button" onClick={()=>void c.retryGuard()}>{l.refresh}</button></p>}
    {closing&&visit&&<p>{l.elsewhere} <button type="button" className="textLink" disabled={c.busy} onClick={visit}>{l.visit}</button></p>}
    <p>{l.notice}</p>
    <section className="draftSlot">
      {c.pending?<p role="status">{c.busy?l.wait:l.loading}</p>:c.error&&!confirm?<>
        <p role="alert">{l.error}</p>
        <button type="button" className="outline" onClick={()=>void c.refresh()}>{l.refresh}</button>
      </>:c.detach?<>
        <p role="alert">{l.detached}</p>
        <div className="row">
          <button type="button" className="outline" onClick={c.cancelDetach}>{l.back}</button>
          <button type="button" className="primary" onClick={()=>void c.act('detach')}>{l.detach}</button>
        </div>
      </>:confirm?<>
        <p role="alert">{prompt}</p>
        <div className="row">
          <button type="button" className="outline" onClick={()=>setConfirm(undefined)}>{l.back}</button>
          <button type="button" className="primary" onClick={()=>submit(confirm)}>{action}</button>
        </div>
      </>:<>
        <div className="draftStamp"><FileClock size={18} aria-hidden/>
          <strong>{saved?l.ready:l.empty}</strong>
          {saved&&c.info&&<time>{new Date(c.info.saved_at*1000).toLocaleString(locale==='he'?'he-IL':'en-US',
            {dateStyle:'medium',timeStyle:'short'})}</time>}
        </div>
        {saved&&<p>{l.privacy}</p>}
        {(c.dirty||saved)&&<div className="draftActions">
          {c.dirty&&<button type="button" className="primary" onClick={()=>saved?setConfirm('save'):submit('save')}>
            <Save size={16} aria-hidden/>{saved?l.replace:l.save}
          </button>}
          {saved&&<button type="button" className={c.dirty?'outline':'primary'}
            onClick={()=>c.dirty?setConfirm('restore'):submit('restore')}>{l.restore}</button>}
          {saved&&<button type="button" className="textLink destructive" onClick={()=>setConfirm('delete')}>
            <Trash2 size={15} aria-hidden/>{l.remove}
          </button>}
        </div>}
      </>}
    </section>
    <footer className="row">
      {c.dirty&&!confirm&&!c.detach&&<button type="button" className="textLink destructive" disabled={c.busy}
        onClick={()=>setConfirm('discard')}>{l.discard}</button>}
      <button type="button" className="outline" disabled={c.busy} onClick={close}>{l.keep}</button>
    </footer>
  </div>
}
