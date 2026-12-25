import {useState,type ReactNode} from 'react'
import type {Locale} from './kinds'

/** A chat model that people can download, described by the program for this Mac and language. */
export type Offer={title:string,large:boolean,memory:number,seconds:number,minimum:number,available:boolean,
  suggested:boolean,started:number,space:number}
export type OfferedPack={name:string,bytes:number,installed:boolean,sha256:string,offer:Offer}

// Storage as Finder shows it. Memory comes in powers of two and is sold as GB.
// The space does not break, so a number never stands apart from its unit.
// A download that has just started is not "0.0 GB".
export const size=(bytes:number)=>bytes>0&&bytes<5e7?Math.ceil(bytes/1e6)+'\u00a0MB':(bytes/1e9).toFixed(1)+'\u00a0GB'
export const memory=(bytes:number)=>Math.round(bytes/2**30)+'\u00a0GB'
// Keeps a number and its unit together inside a Hebrew sentence.
const unit=(text:string)=>'\u2068'+text+'\u2069'

export function ModelCard({pack,locale,selected,state,free,reserve,runtime,offline,blocked,use,download,discard,load,children}:{
  pack:OfferedPack,locale:Locale,selected:boolean,state:string,free:number,reserve:number,runtime:boolean,offline:boolean,blocked:boolean,
  use?:(origin:HTMLButtonElement)=>void,download:()=>void,discard:()=>void,load:()=>void,children:ReactNode
}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const [asked,ask]=useState(false)
  const {title,large,started,space,seconds,suggested}=pack.offer
  const needed=space+reserve,short=needed-free
  const copy=space>pack.bytes
  return <article className="sdModelCard" aria-label={title}>
    <header><strong><bdi>{title}</bdi></strong>
      {selected?<em>{t('Selected','נבחר')}</em>:suggested&&<em>{t('Recommended','מומלץ')}</em>}</header>
    <p>{large?t('Writes much better Hebrew. Slower: on some Macs a letter takes a few minutes. Read a letter before you send it.',
      'כותב עברית הרבה יותר טובה. איטי יותר: במחשבים מסוימים מכתב לוקח כמה דקות. כדאי לקרוא מכתב לפני ששולחים.'):
      t('Quick, and good for English. Read its Hebrew carefully: it often needs rewriting.',
        'מהיר, וטוב לאנגלית. את העברית שלו צריך לקרוא בעיון, ולעיתים קרובות לנסח מחדש.')}</p>
    <dl>
      <div><dt>{pack.installed?t('Size','גודל'):t('Download','הורדה')}</dt><dd><bdi>{size(pack.bytes)}</bdi></dd></div>
      <div><dt>{t('Memory while writing','זיכרון בזמן כתיבה')}</dt><dd>{t('about ','כ־')}<bdi>{Math.round(pack.offer.memory/1e9)+'\u00a0GB'}</bdi></dd></div>
      <div><dt>{t('Time for a letter','זמן למכתב')}</dt><dd>{seconds===30?t('about half a minute','כחצי דקה'):
        t(`about ${seconds} seconds`,`כ־${seconds} שניות`)}</dd></div>
    </dl>
    {pack.installed?<>
      <small>{state}</small>
      <button type="button" disabled={blocked||!use} onClick={e=>use?.(e.currentTarget)}>{t('Test & use','בדיקה ושימוש')}</button>
    </>:!runtime?<small>{started>0&&t(`${size(started)} are already here. `,`${unit(size(started))} כבר ירדו. `)}
      {t('The download comes back together with the program named above. Without it this model cannot answer.',
        'ההורדה תחזור יחד עם התוכנה שלמעלה. בלעדיה המודל הזה לא יכול לענות.')}</small>:offline?<small>{t('Downloads are off in offline mode. You can import the model from a folder below.',
      'אין הורדות במצב לא מקוון. אפשר לייבא את המודל מתיקייה למטה.')}</small>:<>
      <small>{started>0&&t(`${size(started)} are already here. `,`${unit(size(started))} כבר ירדו. `)}
        {t(`Needs ${size(needed)} of free space: ${size(space)} for the ${copy?'model and a temporary copy':'model'} and ${size(reserve)} that always stay free. This Mac has ${size(free)}.`,
          `צריך ${unit(size(needed))} פנויים: ${unit(size(space))} ${copy?'למודל ולעותק זמני':'למודל'}, ועוד ${unit(size(reserve))} שתמיד נשארים פנויים. במחשב יש ${unit(size(free))}.`)}</small>
      {short>0&&<small role="note">{t(`Free up ${size(short)} first.`,`קודם צריך לפנות ${unit(size(short))}.`)}</small>}
      <button type="button" disabled={blocked||short>0} onClick={()=>{ask(false);download()}}>{started>0?
        t('Continue the download…','המשך ההורדה…'):t(`Download ${size(pack.bytes)}…`,`הורדה של ${unit(size(pack.bytes))}…`)}</button>
    </>}
    {!pack.installed&&!offline&&started>0&&<div className="sdModelDiscard">{asked?<>
      <small>{t(`Delete ${size(started)}? The next download starts from zero.`,
        `למחוק ${unit(size(started))}? ההורדה הבאה תתחיל מההתחלה.`)}</small>
      <button type="button" className="sdDangerText" disabled={blocked} onClick={()=>{ask(false);discard()}}>{t('Delete','מחיקה')}</button>
      <button type="button" autoFocus onClick={()=>ask(false)}>{t('Keep','להשאיר')}</button>
    </>:<button type="button" className="sdDangerText" disabled={blocked} onClick={()=>ask(true)}>
      {t('Delete what has arrived…','מחיקת מה שכבר ירד…')}</button>}</div>}
    <details><summary>{t('License, source and details','רישיון, מקור ופרטים')}</summary>
      {children}
      <p>{t('Exact size','גודל מדויק')} · <bdi>{pack.bytes.toLocaleString('en-US')}</bdi> {t('bytes','בתים')}</p>
      <p>SHA-256</p><code dir="ltr">{pack.sha256}</code>
      {!pack.installed&&runtime&&<button type="button" disabled={blocked||free<=reserve} onClick={load}>
        {t('Import from a folder…','ייבוא מתיקייה…')}</button>}
    </details>
  </article>
}

/** The two things people should know without looking for them. Never a pop-up. */
export function ModelAdvice({packs,ram,locale}:{packs:OfferedPack[],ram:number,locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const small=packs.find(p=>!p.offer.large),large=packs.find(p=>p.offer.large)
  if(!small||!large||large.installed)return null
  if(!large.offer.available){
    const here=memory(ram),needed=memory(large.offer.minimum)
    const [ours,theirs]=[here,needed].map(unit)
    return <p>{t(`This Mac has ${here} of memory. The larger model, which writes better Hebrew, needs at least ${needed} and is not offered here.`,
      `במחשב הזה יש ${ours} זיכרון. המודל הגדול, שכותב עברית טובה יותר, צריך לפחות ${theirs}, ולכן הוא לא מוצע כאן.`)}</p>
  }
  if(!small.installed)return null
  return <p>{t('New: a larger model that writes much better Hebrew. Nothing changes until you choose it.',
    'חדש: מודל גדול יותר, שכותב עברית הרבה יותר טובה. שום דבר לא משתנה עד שבוחרים בו.')}</p>
}
