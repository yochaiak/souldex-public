import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {BookOpen,Copy} from 'lucide-react'
import type {Conversation,Locale} from './kinds'
import {copyText,Markdown} from './Markdown'
import {libraryChanged,libraryStorageKey,readLibraryAnswer,type SavedLibraryAnswer} from './libraryAnswer'

type Target={number:number,id:string,owner:string}
type CopyRequest={locale:Locale,text:string,scope:string}
type CopyState='checking'|'copied'|'failed'|'cancelled'

// Export only the evidence visible in this receipt. A synthesis can retain
// additional notes for revocation without including them in the copy.
function copyContents(row:SavedLibraryAnswer,locale:Locale){
  const cited=new Set(Array.from(row.body.matchAll(/\[S([1-6])\]/g),m=>Number(m[1])))
  const sources=row.sources.flatMap((source,i)=>{
    const excerpt=row.mode==='evidence'?source.body:cited.has(i+1)?source.quote:undefined
    return excerpt?.trim()?['[S'+(i+1)+'] '+source.title+'\n'+excerpt]:[]
  })
  return [row.body,...(sources.length?[locale==='he'?'מקורות':'Sources',...sources]:[])].join('\n\n')
}

function sourceScope(row:SavedLibraryAnswer){
  return JSON.stringify([row.mode,row.sources.map(source=>[source.id,source.owner])])
}

export function LibraryAnswer({owner,answer,chats,locale}:{owner:string,answer:string,chats:Conversation[],locale:Locale}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const [state,setState]=useState<{owner:string,answer:string,row?:SavedLibraryAnswer,checking:boolean,open?:Target,copy?:CopyState}>({owner,answer,checking:true})
  const panel=useRef<HTMLElement>(null)
  const status=useRef<HTMLParagraphElement>(null)
  const scope=useRef<{owner:string,answer:string}|undefined>(undefined)
  const access=useRef<(source?:Target,copy?:CopyRequest)=>void>(()=>{})
  useLayoutEffect(()=>{
    scope.current={owner,answer}
    return ()=>{scope.current=undefined}
  },[owner,answer])
  useEffect(()=>{
    let sequence=0,live=true,copying=false,copyInterrupted=false
    let pending:Target|undefined
    const refresh=(source?:Target,copy?:CopyRequest)=>{
      if(source)pending=source
      if(copy){pending=undefined;copyInterrupted=false}
      else if(copying)copyInterrupted=true
      copying=!!copy
      const open=pending,request=++sequence
      const copyState:CopyState|undefined=copy?'checking':copyInterrupted?'cancelled':undefined
      const valid=()=>live&&request===sequence&&scope.current?.owner===owner&&scope.current.answer===answer&&!!panel.current?.isConnected
      setState({owner,answer,checking:true,open,copy:copyState})
      void readLibraryAnswer(owner,answer).then(async row=>{
        if(!valid())return
        const target=open&&row.sources[open.number-1]
        const text=copy?copyContents(row,copy.locale):undefined
        const same=(!open||target?.id===open.id&&target.owner===open.owner)&&
          (!copy||copy.scope===sourceScope(row)&&copy.text===text)
        let result:CopyState|undefined=copyState
        if(copy){
          result='failed'
          if(same){
            try{
              await copyText(text!,panel.current!,valid)
              result='copied'
            }catch{/* Keep the verified view available when the clipboard fails. */}
          }
        }
        if(!valid())return
        pending=undefined
        copying=copyInterrupted=false
        setState({owner,answer,row:same?row:undefined,checking:false,open,copy:result})
      }).catch(()=>{
        if(valid()){
          pending=undefined
          copying=copyInterrupted=false
          setState({owner,answer,checking:false,open,copy:copy?'failed':copyState})
        }
      })
    }
    const eventRefresh=()=>refresh()
    const storage=(event:StorageEvent)=>{if(event.key===libraryStorageKey)refresh()}
    access.current=refresh
    refresh()
    window.addEventListener(libraryChanged,eventRefresh)
    window.addEventListener('storage',storage)
    window.addEventListener('focus',eventRefresh)
    return ()=>{live=false;access.current=()=>{}
      window.removeEventListener(libraryChanged,eventRefresh);window.removeEventListener('storage',storage);window.removeEventListener('focus',eventRefresh)}
  },[owner,answer])
  // The component can be reused while switching conversations. Never
  // render a previous owner's cached row during the next access check.
  const current=state.owner===owner&&state.answer===answer
  const row=current?state.row:undefined
  useLayoutEffect(()=>{
    if(!current||(!state.open&&!state.copy)||!panel.current)return
    const focused=document.activeElement
    const owned=focused===document.body||panel.current.contains(focused)
    if(!row){
      if(owned)status.current?.focus({preventScroll:true})
      return
    }
    if(state.copy){
      if(owned)panel.current.querySelector<HTMLButtonElement>('.sdLibraryCopy')?.focus({preventScroll:true})
      return
    }
    if(!state.open)return
    // Resolve only within this revalidated receipt. Other rendered answers
    // may have the same source numbers, including the same saved token.
    const details=panel.current.querySelector<HTMLDetailsElement>('details[data-library-source="'+state.open.number+'"]')
    if(!details)return
    details.open=true
    if(owned){
      const summary=details.querySelector('summary')
      summary?.focus({preventScroll:true})
      summary?.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  },[current,row,state.open,state.copy,state.checking])
  function openSource(n:number,origin:HTMLElement){
    const source=row?.sources[n-1]
    if(!source)return
    origin.focus({preventScroll:true})
    access.current({number:n,id:source.id,owner:source.owner})
  }
  function copyAnswer(origin:HTMLElement){
    if(!row)return
    origin.focus({preventScroll:true})
    access.current(undefined,{locale,text:copyContents(row,locale),scope:sourceScope(row)})
  }
  return <section ref={panel} className="sdLibraryAnswer" aria-label={t('Knowledge library answer','תשובה מספריית הידע')}>
    {!row?<p ref={status} tabIndex={-1} role="status" className="sdLibraryAnswerState">{
      !current||state.checking?(current&&state.copy==='checking'?
        t('Checking note access before copying…','בדיקת הגישה להערות לפני העתקה…'):
        t('Checking current note access…','בדיקת הגישה העדכנית להערות…')):
        t('This linked answer is no longer available. Note access may have been revoked.','התשובה המקושרת אינה זמינה עוד. ייתכן שהגישה להערות בוטלה.')}</p>:<>
      <div className="sdLibraryAnswerMeta"><BookOpen size={16} aria-hidden/><span>{row.mode==='synthesis'?t('Local synthesis · checked source quotes','תשובה מקומית · ציטוטי מקור שנבדקו'):
        t('Matching notes','הערות מתאימות')}</span></div>
      <Markdown text={row.body} locale={locale} cite={n=>row.sources[n-1]?<button className="sdNoteRef" type="button" dir="ltr"
        aria-label={t('Open note source ','פתיחת מקור ')+n+' · '+row.sources[n-1].title}
        onClick={e=>openSource(n,e.currentTarget)}>[S{n}]</button>:<>[S{n}]</>}/>
      <div className="sdLibraryAnswerMeta">{row.selection==='followup'?
        t('Previous notes checked again · ','בדיקה חוזרת של ההערות הקודמות · ')+row.sources.length:
        <>{row.sources.length} / {row.matched} {t('matching notes reviewed','הערות מתאימות שנבדקו')}
          {row.selection==='expanded'?' · '+t('Locally translated or reformulated search','חיפוש בתרגום או בניסוח מחדש במחשב'):null}</>}</div>
      {row.sources.map((source,i)=><details key={source.id} data-library-source={i+1} open={row.mode==='evidence'?true:undefined}>
        <summary onClick={event=>{
          const details=event.currentTarget.parentElement
          if(details instanceof HTMLDetailsElement&&!details.open){event.preventDefault();openSource(i+1,event.currentTarget)}
        }}><bdi dir="ltr">[S{i+1}]</bdi> <bdi dir="auto">{source.title}</bdi><small dir="auto">{source.owner===owner?t('This conversation','השיחה הזו'):
          chats.find(c=>c.id===source.owner)?.title||t('Authorized shared note','הערה משותפת מורשית')}</small></summary>
        {source.quote&&<blockquote dir="auto">{source.quote}</blockquote>}
        <p dir="auto">{source.body}</p>
      </details>)}
      <div className="sdLibraryActions">
        <button className="sdLibraryCopy" type="button" onClick={e=>copyAnswer(e.currentTarget)}>
          <Copy size={15} aria-hidden/>{t('Copy answer and sources','העתקת התשובה והמקורות')}
        </button>
        {state.copy&&<small role="status">{state.copy==='copied'?t('Answer and sources copied','התשובה והמקורות הועתקו'):
          state.copy==='failed'?t('Copy failed. Try again.','ההעתקה נכשלה. אפשר לנסות שוב.'):
          state.copy==='cancelled'?t('Copy interrupted. Try again.','ההעתקה הופסקה. אפשר לנסות שוב.'):null}</small>}
      </div>
    </>}
  </section>
}
