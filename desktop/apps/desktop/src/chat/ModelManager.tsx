import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {Cpu, RefreshCw} from 'lucide-react'
import type {Controller, Locale} from './kinds'
import {infer, studio, uid} from './tools'
import {Modal} from './ChatControls'
import {voice} from './voice'
import {modelIssue,modelIssueText} from './modelNotice'
import {SpeechTranscript,type RecordingText,type SpeechCue,type TranscriptMode} from './SpeechTranscript'
import {captureMicrophone,recordingLimit} from './microphone'
import {ModelAdvice,ModelCard,memory,size,type Offer,type OfferedPack} from './ModelChoice'
import './ModelManager.css'

type Profile={name:string, bytes:number, maxContext:number, automatic?:boolean, quant:string, sha256:string}
type Pack={name:string, bytes?:number|null, installed:boolean, sha256:string, external?:boolean, offer?:Offer|null}
type ImagePack={name:string,bytes:number,sha256:string,installed:boolean,runtime:boolean,minimumRam:number,ready?:boolean,plan?:'sequential'|'streaming'}
type Inventory={profiles:Profile[], packs:Pack[], missing:number, ram:number, pressure:number, free:number,
  reserve:number, cores:number, ollama:boolean, downloads:boolean, cliSha256?:string, image?:ImagePack}
type Reply={error?:string, cancelled?:boolean, bytes?:number, probed?:boolean, text?:string, cues?:SpeechCue[], sha256?:string}
type Action='download_speech'|'download_chat'|'discard_chat'|'download_status'|'cancel_download'|'inventory'|'verify'|'import'|'speech_probe'|'transcribe'|'mic_transcribe'|'speech_cancel'|'speech_external'|'speech_internal'|'image_import'|'image_probe'|'image_cancel'
const VOICE='ggml-small.bin'
// The program decides which chat models can be downloaded and describes them.
const offered=(pack:Pack):pack is OfferedPack=>!!pack.offer&&!!pack.bytes
const sources:Record<string,string[]>={
  'gemma4:12b':['https://huggingface.co/google/gemma-4-12B-it','https://ollama.com/library/gemma4:12b'],
  'qwen3:14b':['https://huggingface.co/Qwen/Qwen3-14B','https://ollama.com/library/qwen3:14b'],
  'qwen3:4b-instruct':['https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507','https://ollama.com/library/qwen3:4b-instruct'],
  [VOICE]:['https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin',
    'https://github.com/ggml-org/whisper.cpp#memory-usage'],
}

function PackTerms({name,locale}:{name:string,locale:Locale}){
  const t=(en:string,iw:string)=>locale==='he'?iw:en
  const voice=name===VOICE
  const license=voice?'https://github.com/openai/whisper/blob/main/LICENSE':'https://www.apache.org/licenses/LICENSE-2.0'
  return <>
    <p>{voice?t('MIT permits commercial use. Include the copyright and license notices with copies or substantial portions.',
      'רישיון MIT מתיר שימוש מסחרי. יש לצרף את הודעות זכויות היוצרים והרישיון לעותקים או לחלקים מהותיים.'):
      t('Apache 2.0 permits commercial use. When redistributing, include the license, keep required notices and attributions, and mark changed files. Trademark rights are separate.',
        'רישיון Apache 2.0 מתיר שימוש מסחרי. בהפצה יש לצרף את הרישיון, לשמור הודעות ומתן קרדיט כנדרש ולסמן קבצים ששונו. זכויות בסימני מסחר הן נפרדות.')}</p>
    <small>{t('Model references and full license','מקורות המודל והרישיון המלא')}</small>
    {[...sources[name]??[],license].map(url=><code key={url} dir="ltr">{url}</code>)}
  </>
}

function PackReview({pack,locale}:{pack:Pack,locale:Locale}){
  const t=(en:string,iw:string)=>locale==='he'?iw:en
  const voice=pack.name===VOICE, bytes=pack.bytes
  const known=typeof bytes==='number'&&Number.isSafeInteger(bytes)&&bytes>0
  const unknown=t('Unknown','לא ידוע')
  return <div className="sdPackReview">
    <strong><bdi>{pack.name}</bdi></strong>
    <p>{t('Full pack size','גודל החבילה המלאה')} · {known?<><bdi>{bytes.toLocaleString('en-US')}</bdi> {t('bytes','בתים')}</>:unknown}</p>
    <p>{t('Estimated working RAM','אומדן זיכרון RAM להפעלה')} · <bdi>{voice?'~852 MB':known?'~'+size(bytes+2e9):unknown}</bdi></p>
    <small>{voice?t('Estimate from whisper.cpp. Actual use varies with audio and hardware.',
      'אומדן של whisper.cpp. השימוש בפועל תלוי בשמע ובחומרה.'):
      t('For planning, we add 2 GB to the pack size for running the model. Longer chats and different hardware can require more.',
        'לתכנון, הוספנו 2 GB לגודל החבילה להפעלת המודל. שיחות ארוכות וחומרה שונה עשויות לדרוש יותר זיכרון.')}</small>
    <PackTerms name={pack.name} locale={locale}/>
  </div>
}

async function call<T extends object=Reply>(locale:Locale, action:Action, fields:Record<string,string>={}){
  const reply=await studio<T&Reply>({op:'local_models',action,locale,...fields})
  if(reply.error)throw Error(reply.error)
  return reply
}

// Discovery is deliberately cheap. A usable chat route needs an integrity
// check and a completed generation through the actual desktop broker.
export async function probeChat(profile:Profile,locale:Locale,signal:AbortSignal){
  signal.throwIfAborted()
  const result=await call(locale,'verify',{name:profile.name})
  if(result.sha256!==profile.sha256)throw Error('integrity')
  const reply=await infer(profile.name,'chat',[{role:'user',content:'Reply with just the word READY.'}],
    signal,undefined,undefined,'compact')
  if(reply.type!=='done'||!reply.text.trim()||!(reply.outputTokens>0))throw Error('probe')
  return reply.elapsedMs
}

// Minutes until the rest has arrived, as soon as the speed is known.
function remaining({bytes,total,from=0,since}:{bytes:number,total:number,from?:number,since?:number},locale:Locale){
  const seconds=since?(Date.now()-since)/1000:0
  if(seconds<10||bytes<=from)return null
  const minutes=Math.ceil((total-bytes)/((bytes-from)/seconds)/60)
  return ' · '+(locale!=='he'?`about ${minutes} min left`:minutes===1?'עוד כדקה':`עוד כ־${minutes} דקות`)
}

export function ModelManager({c,locale,disabled,open,setOpen,recordingMode=false,onTranscript}:{
  c:Controller,locale:Locale,disabled:boolean,open:boolean,setOpen:(open:boolean)=>void,
  recordingMode?:boolean,onTranscript?:(recording:RecordingText,mode:TranscriptMode,owner:string)=>Promise<boolean>
}){
  const trigger=useRef<HTMLButtonElement>(null)
  const title=locale==='he'?'מודלים מקומיים':'Local models'
  if(!c.configureModel)return null
  return <>
    <button type="button" ref={trigger} aria-label={title} title={title} disabled={disabled}
      onClick={()=>setOpen(true)}><Cpu size={17} aria-hidden/></button>
    {open&&createPortal(<Manager c={c} locale={locale} title={recordingMode?(locale==='he'?'תמלול הקלטה':'Transcribe recording'):title}
      recordingMode={recordingMode} onTranscript={onTranscript} close={()=>setOpen(false)}/>,
      trigger.current?.closest('.sdChat')??document.body)}
  </>
}

function Manager({c,locale,title,close,recordingMode,onTranscript}:{c:Controller,locale:Locale,title:string,close:()=>void,
  recordingMode:boolean,onTranscript?:(recording:RecordingText,mode:TranscriptMode,owner:string)=>Promise<boolean>}){
  const he=locale==='he', t=(en:string,iw:string)=>he?iw:en
  const [info,setInfo]=useState<Inventory>()
  const [job,setJob]=useState('')
  const [chatTest,setChatTest]=useState<'testing'|'stopping'>()
  const testOrigin=useRef<HTMLButtonElement|null>(null)
  const cancelTest=useRef<HTMLButtonElement>(null)
  const returnTestFocus=useRef(false)
  const stoppingFocus=useRef<Element|null>(null)
  const [transfer,track]=useState<{id:string,title:string,bytes:number,total:number,from?:number,since?:number}>()
  const [message,notify]=useState('')
  const [verified,check]=useState<Record<string,string>>({})
  const [speech,setSpeech]=useState(false)
  const [review,setReview]=useState('')
  const [transcript,setTranscript]=useState<RecordingText>()
  const [micPhase,setMicPhase]=useState<'starting'|'recording'|'transcribing'|'stopping'>()
  const [micSeconds,setMicSeconds]=useState(0)
  const microphone=useRef<ReturnType<typeof captureMicrophone>|null>(null)
  const owner=useRef(c.active?.id??'')
  const speechSection=useRef<HTMLElement>(null)
  const focusedSpeech=useRef(false)
  const [imageReview,setImageReview]=useState(false)
  const [imageJob,setImageJob]=useState('')
  const [imagePrompt,setImagePrompt]=useState('A yellow flower in a blue ceramic vase on a wooden table in natural daylight')
  const [generated,setGenerated]=useState<{png:string,elapsedMs:number,peakRss:number,peakFootprint:number,prompt:string}>()
  const active=useRef<AbortController|null>(null)
  const voicePack=info?.packs.find(p=>p.name===VOICE)
  const offers=(info?.packs??[]).filter(offered)
  // A model that needs more memory than this Mac has is never offered. If it
  // is installed, it stays in the list below and only the user can choose it.
  // The recommended one comes first.
  const cards=offers.filter(p=>p.offer.available).sort((a,b)=>Number(b.offer.suggested)-Number(a.offer.suggested))
  const packs=(info?.packs??[]).filter(p=>!offered(p))
  const others=(info?.profiles??[]).filter(p=>!cards.some(card=>card.name===p.name))
  const automatic=(info?.profiles??[]).filter(p=>p.automatic!==false)
  const tested=(p?:Profile)=>p&&verified[p.name]===p.sha256?t('Local reply tested here','תשובה מקומית נבדקה כאן'):
    p&&verified[p.name]===''?t('Check incomplete','הבדיקה לא הושלמה'):t('Installed · not checked here','מותקן · טרם נבדק כאן')
  const blocked=!!job||c.busy
  const restricted=!!info&&info.pressure>=4
  useLayoutEffect(()=>{
    if(!recordingMode||!info||blocked||focusedSpeech.current||!speechSection.current)return
    focusedSpeech.current=true
    speechSection.current.scrollIntoView({block:'start'})
    speechSection.current.focus({preventScroll:true})
  },[recordingMode,info,blocked])
  useLayoutEffect(()=>{
    const origin=testOrigin.current
    if(chatTest==='testing'&&origin?.isConnected)cancelTest.current?.focus({preventScroll:true})
    if(chatTest==='stopping')stoppingFocus.current=document.activeElement
    if(!chatTest&&!job&&origin){
      if(returnTestFocus.current&&origin.isConnected&&!origin.disabled)origin.focus({preventScroll:true})
      testOrigin.current=null
      stoppingFocus.current=null
      returnTestFocus.current=false
    }
  },[chatTest,job])
  function stopChatTest(){
    if(chatTest!=='testing')return
    returnTestFocus.current=document.activeElement===cancelTest.current
    setChatTest('stopping')
    setJob(t('Stopping model test…','עוצר את בדיקת המודל…'))
    active.current?.abort()
  }
  function explain(error:unknown){
    const key=error instanceof Error?error.message:String(error)
    const issue=modelIssue(error)
    if(issue)return modelIssueText(issue,locale)
    return key==='transfer'?t('Transfer interrupted. Try again to resume or choose a local copy.',
      'ההעברה נעצרה. אפשר לנסות שוב להמשיך בהורדה או לבחור עותק מקומי.'):
      key==='offline'?t('Downloads are unavailable in offline mode.','אין אפשרות להוריד במצב לא מקוון.'):
      key==='disk'?t('There is not enough free space. At least 21.5 GB have to stay free on this Mac. What has arrived is kept, and you can continue later.',
        'אין מספיק מקום פנוי. לפחות 21.5 GB צריכים להישאר פנויים במחשב. מה שכבר ירד נשמר, ואפשר להמשיך אחר כך.'):
      key==='memory'?t('This model needs more memory than this Mac has.','המודל הזה צריך יותר זיכרון ממה שיש במחשב הזה.'):
      key==='timeout'?t('The local test exceeded its time budget.','הבדיקה המקומית חרגה ממגבלת הזמן.'):
      key==='external'||key==='storage'?t('Check that the external disk is connected and the chosen folder supports private storage.',
        'בדקו שהכונן החיצוני מחובר והתיקייה שנבחרה תומכת באחסון פרטי.'):
      key==='integrity'||key==='exists'?t('The file is different or already exists. Nothing was replaced.',
        'הקובץ שונה או כבר קיים. לא הוחלפו קבצים.'):
      key==='audio'?t('Couldn’t read this recording. Choose a complete local audio or video file with an audio track in one of the formats below.',
        'לא ניתן לקרוא את ההקלטה. בחרו קובץ שמע או וידאו שלם עם ערוץ שמע ששמור במחשב באחד הפורמטים שלמטה.'):
      key==='microphone_permission'?t('Microphone access was denied. Allow it in macOS privacy settings to record, or choose a file.',
        'הגישה למיקרופון נדחתה. אפשר לאשר אותה בהגדרות הפרטיות של macOS או לבחור קובץ.'):
      key==='microphone_unavailable'?t('The microphone is unavailable. Check your audio input and permissions, or choose a file.',
        'המיקרופון אינו זמין. בדקו את התקן הקלט וההרשאות או בחרו קובץ.'):
      key==='microphone_empty'?t('No microphone audio was captured. Check the input and try again.',
        'לא נקלט שמע מהמיקרופון. בדקו את הקלט ונסו שוב.'):
      key==='pressure'?modelIssueText('memory',locale):key==='data_busy'?modelIssueText('busy',locale):
      t('The local check failed. Check the installation and try again.',
        'הבדיקה המקומית נכשלה. בדקו את ההתקנה ונסו שוב.')
  }
  async function run(label:string,fn:(signal:AbortSignal)=>Promise<void>){
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    setJob(label);notify('')
    try{await fn(controller.signal)}
    catch(error){if(!controller.signal.aborted)notify(explain(error))}
    finally{if(active.current===controller){active.current=null;setJob('')}}
  }
  async function refresh(signal:AbortSignal){
    setSpeech(false);setReview('');check({});setInfo(undefined);setImageReview(false);setGenerated(undefined)
    const next=await call<Inventory>(locale,'inventory')
    if(!signal.aborted){setInfo(next);return next}
  }
  // After a stop the card has to say how much is here, and the free space has
  // changed. The rest of the page stays as it is.
  async function measure(signal:AbortSignal){
    if(signal.aborted)return
    try{
      const next=await call<Inventory>(locale,'inventory')
      if(!signal.aborted)setInfo(next)
    }catch{ /* The page keeps what it knew. */ }
  }
  const reload=()=>run(t('Checking local storage…','בודק אחסון מקומי…'),async signal=>{await refresh(signal)})
  useEffect(()=>{
    void reload()
    return ()=>{active.current?.abort();active.current=null}
  },[])
  async function select(origin:HTMLButtonElement,profile?:Profile){
    await run(t('Checking files and testing a short local reply…','בודק קבצים ומנסה תשובה קצרה במכשיר…'),async signal=>{
      testOrigin.current=origin
      setChatTest('testing')
      const candidates=profile?[profile]:automatic
      try{
        for(const item of candidates){
          try{
            const ms=await probeChat(item,locale,signal)
            signal.throwIfAborted()
            await c.configureModel?.(item.name,!profile,signal)
            signal.throwIfAborted()
            check(prev=>({...prev,[item.name]:item.sha256}))
            notify(t('Local reply received','התקבלה תשובה מקומית')+(ms?' · '+(ms/1000).toFixed(1)+t(' s',' שניות'):''))
            return
          }catch(error){
            if(signal.aborted)return
            check(prev=>({...prev,[item.name]:''}))
            if(profile||['memory','busy'].includes(modelIssue(error)??'')||
              ['pressure','data_busy'].includes(error instanceof Error?error.message:String(error)))throw error
          }
        }
        throw Error('probe')
      }finally{
        if(signal.aborted)notify(t('Model test cancelled. Your selection is unchanged.','בדיקת המודל בוטלה. הבחירה שלכם נשמרה.'))
        const focused=document.activeElement
        returnTestFocus.current=focused===cancelTest.current||focused===document.body||focused===origin.closest('dialog')||
          returnTestFocus.current&&focused===stoppingFocus.current
        setChatTest(undefined)
      }
    })
  }
  function download(pack:Pack){
    const total=pack.bytes,chat=offered(pack)&&pack.offer.available
    if(!info?.downloads||pack.installed||pack.external||(chat?!info.ollama:pack.name!==VOICE)||!total||blocked||restricted)return
    const title=chat?pack.offer.title:'Whisper'
    void run(t(`Waiting for your approval to download ${title}…`,`ממתין לאישור להורדה של ${title}…`),async signal=>{
      const job=uid()
      track({id:job,title,bytes:0,total})
      const cancel=()=>{void call(locale,'cancel_download',{job}).catch(()=>{})}
      signal.addEventListener('abort',cancel,{once:true})
      let waiting=false
      const poll=window.setInterval(async()=>{
        if(waiting)return
        waiting=true
        try{
          const frame=await call<{active:boolean,bytes:number}>(locale,'download_status',{job})
          if(frame.active&&!signal.aborted&&Number.isSafeInteger(frame.bytes)&&frame.bytes>=0&&frame.bytes<=total)
            track(current=>current?.id!==job?current:{...current,bytes:frame.bytes,
              // Bytes from an earlier transfer say nothing about the speed.
              from:current.from??frame.bytes,since:frame.bytes>(current.from??frame.bytes)?current.since??Date.now():undefined})
        }catch{ /* The final response determines success. */ }
        finally{waiting=false}
      },750)
      try{
        const result=await call(locale,chat?'download_chat':'download_speech',{job,name:pack.name,sha256:pack.sha256})
        if(signal.aborted)return
        if(result.cancelled){
          await measure(signal)
          notify(t('Download cancelled. A partial transfer can be resumed with approval.',
            'ההורדה בוטלה. ניתן להמשיך הורדה חלקית לאחר אישור.'))
          return
        }
        // The native import reports newly copied bytes, which can be zero
        // when the verified pack already exists or shares local blobs.
        if(result.sha256!==pack.sha256||chat&&(typeof result.bytes!=='number'||
          !Number.isSafeInteger(result.bytes)||result.bytes<0||result.bytes>total))throw Error('integrity')
        const updated=await refresh(signal)
        if(signal.aborted)return
        if(chat&&!updated?.packs.some(p=>p.name===pack.name&&p.sha256===pack.sha256&&p.installed))throw Error('integrity')
        notify(chat?t(`${title} is installed. Choose “Test & use” to chat with it.`,
          `${title} מותקן. כדי לשוחח איתו בוחרים "בדיקה ושימוש".`)+(c.model?' '+
          t('Until then your current model stays.','עד אז נשאר המודל הנוכחי.'):''):
          t('Whisper verified. Test the speech engine before transcribing.',
            'המודל אומת. בדקו את מנוע התמלול לפני השימוש.'))
      }catch(error){
        await measure(signal)
        throw error
      }finally{
        clearInterval(poll)
        signal.removeEventListener('abort',cancel)
        track(undefined)
      }
    })
  }
  function discard(pack:OfferedPack){
    void run(t('Deleting the started download…','מוחק את ההורדה שהתחילה…'),async signal=>{
      const result=await call(locale,'discard_chat',{job:uid(),name:pack.name,sha256:pack.sha256}).catch(()=>undefined)
      await measure(signal)
      if(signal.aborted)return
      notify(result?.sha256===pack.sha256&&result.bytes===0?
        t('Deleted. The next download starts from zero.','נמחק. ההורדה הבאה תתחיל מההתחלה.'):
        t('Not everything could be deleted. Open SOULDEX again and try once more.','לא הכול נמחק. כדאי לפתוח מחדש את SOULDEX ולנסות שוב.'))
    })
  }
  function install(pack:Pack){
    void run(t('Verifying and copying the selected pack…','מאמת ומעתיק את החבילה שנבחרה…'),async signal=>{
      const result=await call(locale,'import',{name:pack.name})
      if(result.cancelled)return
      await refresh(signal)
      notify(t('Pack verified. Run a local test to use it.','החבילה אומתה. יש לבדוק אותה במכשיר לפני השימוש.'))
    })
  }
  function changeStorage(external:boolean){
    void run(t('Verifying speech model storage…','בודק את אחסון מודל התמלול…'),async signal=>{
      const result=await call(locale,external?'speech_external':'speech_internal')
      if(result.cancelled)return
      await refresh(signal)
      notify(t('Storage changed. Test the speech model again before use.',
        'מיקום האחסון השתנה. יש לבדוק שוב את מודל התמלול לפני השימוש.'))
    })
  }
  function importImage(){
    void run(t('Verifying and copying the local image model…','מאמת ומעתיק את מודל התמונות המקומי…'),async signal=>{
      const result=await call(locale,'image_import')
      if(result.cancelled)return
      if(result.sha256!==info?.image?.sha256)throw Error('integrity')
      await refresh(signal)
      notify(t('Image pack imported. Generate a test image to check the runtime.','חבילת התמונות יובאה. צרו תמונת בדיקה כדי לבדוק את המנוע.'))
    })
  }
  function generateImage(){
    if(!info?.image?.installed||!info.image.runtime||!imagePrompt.trim()||new TextEncoder().encode(imagePrompt).length>2048)return
    void run(t('Generating a 512 × 512 image on this Mac…','יוצר תמונה בגודל 512 × 512 במחשב הזה…'),async signal=>{
      const job=uid()
      setGenerated(undefined);setImageJob(job)
      const cancel=()=>{void call(locale,'image_cancel',{job}).catch(()=>{})}
      signal.addEventListener('abort',cancel,{once:true})
      try{
        const result=await call<{png:string,elapsedMs:number,peakRss:number,peakFootprint:number,ready:boolean}>(locale,'image_probe',{job,prompt:imagePrompt})
        if(signal.aborted)return
        if(result.cancelled){notify(t('Image generation cancelled.','יצירת התמונה בוטלה.'));return}
        if(!result.probed||result.ready!==true||!result.png||!(result.elapsedMs>=0)||!(result.peakRss>0)||!(result.peakFootprint>0))throw Error('probe')
        setGenerated({png:result.png,elapsedMs:result.elapsedMs,peakRss:result.peakRss,peakFootprint:result.peakFootprint,prompt:imagePrompt})
        setInfo(current=>current?.image?{...current,image:{...current.image,ready:true}}:current)
        notify(t('Image generation verified. You can now request an image in chat.','יצירת התמונות אומתה. אפשר לבקש תמונה בשיחה.'))
      }finally{signal.removeEventListener('abort',cancel);setImageJob('')}
    })
  }
  function audio(transcribe:boolean){
    const fingerprint=info?.cliSha256
    if(!fingerprint)return
    void run(transcribe?t('Transcribing on this Mac…','מתמלל במחשב הזה…'):
      t('Testing the speech engine locally…','בודק את מנוע התמלול במכשיר…'),async signal=>{
      if(transcribe)setTranscript(undefined)
      const result=await call(locale,transcribe?'transcribe':'speech_probe',{fingerprint})
      signal.throwIfAborted()
      if(result.cancelled){
        if(transcribe)setTranscript(transcript)
        return
      }
      if(!result.probed)throw Error('probe')
      setSpeech(true)
      if(transcribe)setTranscript({text:result.text??'',cues:result.cues})
      else notify(t('Speech model loaded and tested.','מודל התמלול נטען ונבדק.'))
    })
  }
  function recordMicrophone(){
    const fingerprint=info?.cliSha256
    if(!fingerprint||blocked||restricted||!voicePack?.installed||active.current)return
    void run(t('Waiting for microphone access…','ממתין לגישה למיקרופון…'),async signal=>{
      setMicPhase('starting');setMicSeconds(0)
      const capture=captureMicrophone(signal,()=>{
        setMicPhase('recording');setJob(t('Recording on this Mac…','מקליט במחשב הזה…'))
      },setMicSeconds)
      microphone.current=capture
      try{
        const pcm=await capture.result
        if(!pcm||signal.aborted)return
        setMicPhase('transcribing');setJob(t('Transcribing on this Mac…','מתמלל במחשב הזה…'))
        const id=uid(),cancel=()=>{void call(locale,'speech_cancel',{job:id}).catch(()=>{})}
        signal.addEventListener('abort',cancel,{once:true})
        try{
          const reply=await call(locale,'mic_transcribe',{job:id,fingerprint,pcm})
          signal.throwIfAborted()
          if(reply.cancelled)return
          if(!reply.probed)throw Error('probe')
          setSpeech(true);setTranscript({text:reply.text??'',cues:reply.cues})
        }finally{signal.removeEventListener('abort',cancel)}
      }finally{
        microphone.current=null;setMicPhase(undefined)
        if(signal.aborted)notify(t('Recording discarded.','ההקלטה נמחקה.'))
      }
    })
  }
  function discardMicrophone(){
    if(!micPhase||micPhase==='stopping')return
    setMicPhase('stopping');setJob(t('Stopping recording…','עוצר את ההקלטה…'))
    active.current?.abort()
  }
  function useTranscript(mode:TranscriptMode){
    if(!transcript||!onTranscript||blocked)return
    void run(t('Adding the transcript to the conversation…','מצרף את התמלול לשיחה…'),async signal=>{
      const added=await onTranscript(transcript,mode,owner.current)
      signal.throwIfAborted()
      if(added)close()
      else notify(t('The conversation draft cannot accept this transcript. Copy the text or make room in the draft.',
        'לא ניתן להוסיף את התמלול לטיוטת השיחה. אפשר להעתיק את הטקסט או לפנות מקום בטיוטה.'))
    })
  }
  return <Modal t={voice[locale]} title={title} kind="sdModels" close={close}>
    <p className="sdModelIntro">{t('Uses files on this Mac. Checks run locally. Nothing downloads automatically.',
      'הבדיקות פועלות במחשב הזה על קבצים מקומיים. אין הורדות אוטומטיות.')}</p>
    <div className="sdModelNotice" role="status" aria-live="polite">{transfer?.since?
      t(`Downloading ${transfer.title}…`,`מוריד את ${transfer.title}…`):job||message}
      {chatTest&&<button type="button" ref={cancelTest} className="sdCancelModelTest" disabled={chatTest==='stopping'}
        onClick={stopChatTest}>{t('Cancel model test','ביטול בדיקת המודל')}</button>}
      {transfer&&<div className="sdModelTransfer">
        <progress max={transfer.total} value={transfer.bytes} aria-label={t('Download progress','התקדמות ההורדה')}/>
        <bdi>{Math.floor(100*transfer.bytes/transfer.total)}%</bdi>
        <small>{transfer.bytes===transfer.total?t('Everything is here. Checking the files…','הכול ירד. הקבצים נבדקים עכשיו…'):<>
          <bdi>{size(transfer.bytes)} / {size(transfer.total)}</bdi>{remaining(transfer,locale)}
          {' · '}{t('Keep this window open. If you close it, the download stops and you can continue it later.',
            'צריך להשאיר את החלון הזה פתוח. אם סוגרים אותו ההורדה נעצרת, ואפשר להמשיך אותה אחר כך.')}</>}</small>
        <button type="button" onClick={()=>void call(locale,'cancel_download',{job:transfer.id}).catch(()=>{})}>
          {t('Cancel download','ביטול הורדה')}</button>
      </div>}
      {imageJob&&<button type="button" onClick={()=>void call(locale,'image_cancel',{job:imageJob}).catch(()=>{})}>
        {t('Cancel image generation','ביטול יצירת תמונה')}</button>}
    </div>
    <div className="sdModelShelf">
      <strong>{t('Device','המכשיר')}</strong>
      <button type="button" disabled={blocked} onClick={reload}><RefreshCw size={14}/>{t('Refresh','רענון')}</button>
    </div>
    {info&&<>
      <div className="sdModelFacts">
        <div>{t('Memory','זיכרון')}<bdi>{memory(info.ram)}</bdi></div>
        <div>{t('Free storage','אחסון פנוי')}<bdi>{size(info.free)}</bdi></div>
        <div>{t('Memory pressure','עומס זיכרון')}<b>{restricted?t('Critical','קריטי'):info.pressure===2?
          t('High','גבוה'):info.pressure===1?t('Normal','תקין'):t('Unknown','לא ידוע')}</b></div>
      </div>
      <div className="sdModelShelf">
        <strong>{t('Chat','שיחה')}</strong>
        <button type="button" disabled={blocked||restricted||!automatic.length}
          onClick={e=>void select(e.currentTarget)}>{t('Test and choose automatically','בדיקה ובחירה אוטומטית')}</button>
      </div>
      {!info.ollama&&<p role="note">{t('SOULDEX needs its own copy of the program Ollama for chats. The copy is missing or was changed, so no chat model can answer. Close SOULDEX and run ',
        'לשיחות צריך SOULDEX עותק משלו של התוכנה Ollama. העותק חסר או השתנה, ולכן אף מודל שיחה לא יכול לענות. צריך לסגור את SOULDEX ולהריץ את הפקודה ')}
        <code dir="ltr" className="sdModelCommand">./SOULDEX.command setup</code>{t(' in the folder of the setup kit. Your chats and models stay, and an Ollama that you installed yourself stays as it is.',
        ' בתיקייה של ערכת ההתקנה. השיחות והמודלים נשארים, וגם Ollama שהתקנתם בעצמכם נשאר כמו שהוא.')}</p>}
      {info.ollama&&!info.profiles.length&&<p>{t('No local chat model is installed yet.','עדיין לא מותקן מודל שיחה מקומי.')}</p>}
      {restricted&&<p>{t('Memory pressure is critical. Refresh when memory is available before testing a model.',
        'עומס הזיכרון קריטי. רעננו כשהזיכרון יתפנה לפני בדיקת מודל.')}</p>}
      {info.ollama&&<ModelAdvice packs={offers} ram={info.ram} locale={locale}/>}
      {!!cards.length&&<div className="sdModelCards">{cards.map(p=>{
        const profile=info.profiles.find(item=>item.name===p.name)
        return <ModelCard key={p.name} pack={p} locale={locale} selected={p.name===c.model} state={tested(profile)}
          free={info.free} reserve={info.reserve} runtime={info.ollama} offline={!info.downloads} blocked={blocked||restricted}
          use={profile&&(origin=>void select(origin,profile))} download={()=>download(p)} discard={()=>discard(p)} load={()=>install(p)}>
          <PackTerms name={p.name} locale={locale}/>
        </ModelCard>})}</div>}
      {others.map(p=><div className="sdModelRow" key={p.name}>
        <div><bdi>{p.name}</bdi>{p.name===c.model&&<em>{t('Selected','נבחר')}</em>}
          <small><bdi>{size(p.bytes)} · {p.quant} · {p.maxContext}</bdi> {t('token budget','תקציב אסימונים')}</small>
          {p.automatic===false&&<small>{t('Needs more memory than this Mac has. It is only used if you choose it.',
            'צריך יותר זיכרון ממה שיש במחשב הזה. הוא פועל רק אם בוחרים בו.')}</small>}
          <small>{tested(p)}</small></div>
        <button type="button" disabled={blocked||restricted} onClick={e=>void select(e.currentTarget,p)}>
          {t('Test & use','בדיקה ושימוש')}</button>
      </div>)}
      {info.image&&<>
        <div className="sdModelShelf"><strong>{t('Image generation','יצירת תמונות')}</strong></div>
        <div className="sdModelRow"><div><bdi>{info.image.name}</bdi>
          <small><bdi>{size(info.image.bytes)} · Apache 2.0</bdi></small>
          <small>{info.image.installed?t('Pack present','החבילה קיימת'):t('Local pack required','נדרשת חבילה מקומית')}</small>
          {info.image.plan==='sequential'&&<small>{t('Sequential MLX component loading','טעינת רכיבי MLX בשלבים')}</small>}
          {info.image.plan==='streaming'&&<small>{t('Streaming MLX layer loading','טעינת שכבות MLX בהזרמה')}</small>}
          <small>{info.image.ready?t('Verified · available for image requests in chat','אומת · זמין לבקשות יצירת תמונה בשיחה'):
            info.image.runtime?t('Candidate MLX runtime detected · generation untested','נמצא מנוע MLX מתאים לבדיקה · היצירה טרם נבדקה'):
            t('Verified MLX runtime unavailable','מנוע MLX מאומת אינו זמין')}</small>
          <details><summary>SHA-256</summary><code dir="ltr">{info.image.sha256}</code></details>
        </div>{!info.image.installed&&<button type="button" disabled={blocked} aria-expanded={imageReview}
          onClick={()=>setImageReview(!imageReview)}>{imageReview?t('Cancel','ביטול'):t('Review image pack…','בדיקת חבילת תמונות…')}</button>}</div>
        {imageReview&&<div className="sdPackPanel sdPackReview">
          <p>{t('Import the exact FLUX.2 Klein 4B Ollama pack from a local models folder. The original stays in place.','ייבאו את חבילת FLUX.2 Klein 4B המדויקת של Ollama מתיקיית מודלים מקומית. המקור יישאר במקומו.')}</p>
          <p>{t('Installed size','גודל ההתקנה')} · <bdi>{info.image.bytes.toLocaleString('en-US')}</bdi> {t('bytes','בתים')}</p>
          <p>{t('Apache 2.0 permits commercial use with applicable license and notice requirements. At least 24 GiB of memory and normal memory pressure are required for this experimental local test.','רישיון Apache 2.0 מתיר שימוש מסחרי בכפוף לדרישות הרישיון וההודעות. לבדיקה המקומית הניסיונית נדרשים לפחות 24 GiB זיכרון ועומס זיכרון תקין.')}</p>
          <code dir="ltr">https://ollama.com/x/flux2-klein</code>
          <code dir="ltr">https://huggingface.co/black-forest-labs/FLUX.2-klein-4B</code>
          <code dir="ltr">https://huggingface.co/Qwen/Qwen3-4B</code>
          <code dir="ltr">https://www.apache.org/licenses/LICENSE-2.0</code>
          <button type="button" disabled={blocked||info.free<info.reserve+info.image.bytes+2**21} onClick={importImage}>
            {t('Choose local image pack…','בחירת חבילת תמונות מקומית…')}</button>
        </div>}
        {info.image.installed&&info.image.runtime&&<div className="sdPackPanel">
          <label htmlFor="sdImagePrompt">{t('Describe a test image','תארו תמונת בדיקה')}</label>
          <textarea id="sdImagePrompt" value={imagePrompt} maxLength={2048} disabled={blocked}
            onChange={event=>setImagePrompt(event.target.value)}/>
          <button type="button" disabled={blocked||info.pressure!==1||info.ram<info.image.minimumRam||
              info.free<info.reserve+64*2**20||!imagePrompt.trim()||new TextEncoder().encode(imagePrompt).length>2048}
            onClick={generateImage}>{t('Generate test image locally','יצירת תמונת בדיקה מקומית')}</button>
          {generated&&<div><img style={{maxWidth:'100%',height:'auto',display:'block',marginBlockStart:12}} width="512" height="512"
            src={'data:image/png;base64,'+generated.png} alt={generated.prompt}/>
            <small><bdi>512 × 512 · {(generated.elapsedMs/1000).toFixed(1)} s</bdi> · {t('Sampled peak physical footprint','שיא זיכרון פיזי שנדגם')} <bdi>{size(generated.peakFootprint)}</bdi> · RSS <bdi>{size(generated.peakRss)}</bdi></small></div>}
        </div>}
      </>}
      <div className="sdModelShelf"><strong>{t('Optional packs','חבילות לבחירה')}</strong>
        <small>{t('Missing','חסרות')} · {packs.filter(p=>!p.installed).length}</small></div>
      <p>{info.ollama?t('Choose a local Ollama models folder or the speech file below. Imports keep existing files and leave 21.5 GB free.',
        'בחרו תיקיית models של Ollama או את קובץ התמלול שלמטה. הייבוא שומר קבצים קיימים ומשאיר 21.5 GB פנויים.'):
        t('You can import the speech file below. That keeps existing files and leaves 21.5 GB free.',
          'אפשר לייבא את קובץ התמלול שלמטה. הייבוא שומר קבצים קיימים ומשאיר 21.5 GB פנויים.')}</p>
      {packs.map(p=><div key={p.name}>
        <div className="sdModelRow">
          <div><bdi>{p.name}</bdi><small>{p.name===VOICE?t('Whisper multilingual','Whisper רב־לשוני'):
            t('Ollama chat','שיחת Ollama')} · <bdi>{p.bytes?size(p.bytes):t('Size unknown','הגודל לא ידוע')}</bdi></small>
            <details><summary>SHA-256</summary><code dir="ltr">{p.sha256}</code></details></div>
          {p.installed?<em>{t('Present','קיים')}</em>:p.external?<em>{t('Unavailable','לא זמין')}</em>:
            (info.ollama||p.name===VOICE)&&Object.hasOwn(sources,p.name)&&<button type="button" disabled={blocked} aria-expanded={review===p.name}
              onClick={()=>setReview(review===p.name?'':p.name)}>{review===p.name?t('Cancel','ביטול'):t('Import…','ייבוא…')}</button>}
        </div>
        {review===p.name&&<div className="sdPackPanel">
          <PackReview pack={p} locale={locale}/>
          <button type="button" disabled={blocked||info.free<=info.reserve} onClick={()=>install(p)}>
            {t('Choose local source…','בחירת מקור מקומי…')}</button>
          {p.name===VOICE&&!p.installed&&!p.external&&p.bytes!=null&&<>
            <p>{t('Download and installed size are the same. Audio stays on this Mac. A verified whisper-cli installation is also required.',
              'גודל ההורדה זהה לגודל ההתקנה. ההקלטות נשארות במחשב. נדרשת גם התקנה מאומתת של whisper-cli.')}</p>
            {!info.downloads?<small>{t('Local import only in offline mode.','במצב לא מקוון אפשר לייבא קבצים מקומיים בלבד.')}</small>:<>
              <small>{t('Each transfer from Hugging Face requires confirmation on this Mac. Closing this window stops the transfer.',
                'כל הורדה מ־Hugging Face דורשת אישור במחשב. סגירת החלון עוצרת את ההורדה.')}</small>
              <button type="button" disabled={blocked||restricted||info.free<info.reserve+p.bytes+2**21}
                onClick={()=>download(p)}>{t('Review download…','בדיקת פרטי ההורדה…')}</button>
            </>}
          </>}
        </div>}
      </div>)}
      <section ref={speechSection} tabIndex={-1} aria-label={t('Transcription','תמלול')}>
      <div className="sdModelShelf"><strong>{t('Transcription','תמלול')}</strong></div>
      {recordingMode&&!voicePack?.installed&&<p>{t('Review the Whisper small pack under Optional packs to prepare local transcription.',
        'בדקו את חבילת Whisper small באזור חבילות לבחירה כדי להכין תמלול מקומי.')}</p>}
      {voicePack?.external?<div className="sdPackPanel">
        <p>{voicePack.installed?t('Using the external speech model. Switching back keeps the external file.',
          'מודל התמלול נמצא בכונן החיצוני. חזרה למחשב תשאיר את הקובץ החיצוני במקומו.'):
          t('External model unavailable. Reconnect the disk or verify and use the original on this Mac.',
            'המודל החיצוני אינו זמין. חברו מחדש את הכונן או אמתו את המקור במחשב וחזרו להשתמש בו.')}</p>
        <button type="button" disabled={blocked} onClick={()=>changeStorage(false)}>{t('Use original on this Mac','שימוש במקור במחשב')}</button>
      </div>:voicePack?.installed&&<div className="sdPackPanel">
        <p>{t('Choose a folder on an external APFS or HFS+ disk with ownership enabled. We create or reuse a private SOULDEX Whisper folder for the verified model. Audio stays on this Mac. Keeping the original frees no internal space.',
          'בחרו תיקייה בכונן חיצוני מסוג APFS או HFS+ עם הרשאות בעלות פעילות. המודל המאומת יישמר בתיקייה פרטית בשם SOULDEX Whisper. השמע יישאר במחשב. שמירת המקור לא תפנה מקום במחשב.')}</p>
        <button type="button" disabled={blocked} onClick={()=>changeStorage(true)}>{t('Copy & use external disk…','העתקה ושימוש בכונן חיצוני…')}</button>
      </div>}
      {!info.cliSha256?<p>{t('Verified whisper-cli unavailable. A local Homebrew installation is required.',
        'לא נמצא whisper-cli שעבר אימות. נדרשת התקנה מקומית של Homebrew.')}</p>:<>
        <details><summary>whisper-cli · SHA-256</summary><code dir="ltr">{info.cliSha256}</code></details>
        <p>{t('Choose one local audio or video recording.','בחרו הקלטת שמע או וידאו אחת ששמורה במחשב.')} <bdi dir="ltr">M4A, MP3, AAC, FLAC, WAV, AIFF, MP4, MOV, M4V</bdi></p>
        <p>{t('Video transcription uses the first audio track with local FFmpeg. Times refer to the decoded audio.',
          'תמלול וידאו משתמש בערוץ השמע הראשון באמצעות FFmpeg המקומי. הזמנים מתייחסים לשמע שחולץ.')}</p>
        <p>{t('Up to 15 minutes and 256 MiB. SOULDEX converts the audio on this Mac and leaves the original unchanged. Review the transcript for errors.',
          'עד 15 דקות ו־256 MiB. המרת השמע נעשית במחשב הזה והקובץ המקורי נשאר ללא שינוי. בדקו את התמלול לאיתור שגיאות.')}</p>
        <button type="button" disabled={blocked||restricted||!voicePack?.installed} onClick={()=>audio(speech||recordingMode)}>
          {speech||recordingMode?t('Choose recording…','בחירת הקלטה…'):t('Test speech model','בדיקת מודל התמלול')}</button>
        {recordingMode&&<div className="sdPackPanel">
          <p>{t('Record up to 60 seconds with your microphone. The clip is transcribed locally for review and then discarded.',
            'הקליטו עד 60 שניות דרך המיקרופון. ההקלטה תתומלל במחשב לבדיקה ולאחר מכן תימחק.')}</p>
          {!micPhase?<button type="button" disabled={blocked||restricted||!voicePack?.installed} onClick={recordMicrophone}>
            {t('Record microphone','הקלטה מהמיקרופון')}</button>:<>
            {micPhase==='recording'&&<div className="sdCueTools">
              <span role="status" dir="ltr">{micSeconds} / {recordingLimit} s</span>
              <button type="button" onClick={()=>microphone.current?.stop()}>{t('Stop & transcribe','עצירה ותמלול')}</button>
            </div>}
            <button type="button" disabled={micPhase==='stopping'} onClick={discardMicrophone}>
              {t('Discard recording','מחיקת ההקלטה')}</button>
          </>}
        </div>}
        {transcript&&<>
          <SpeechTranscript recording={transcript} locale={locale}/>
          {onTranscript&&transcript.text.trim()&&<div className="sdCueTools">
            <button type="button" disabled={blocked} onClick={()=>useTranscript('message')}>
              {t('Use transcript as message','שימוש בתמלול כהודעה')}
            </button>
            <button type="button" disabled={blocked} onClick={()=>useTranscript('attachment')}>
              {t('Attach transcript to conversation','צירוף התמלול לשיחה')}
            </button>
          </div>}
        </>}
      </>}
      </section>
    </>}
  </Modal>
}
