import {useEffect,useRef,useState} from 'react'
import {Square,Volume2} from 'lucide-react'
import {studio,uid} from './tools'
import {SpeechPlayer,type SpeechState} from './speech'
import type {Locale} from './kinds'

const player=new SpeechPlayer(studio,uid)
const labels={
  en:{idle:'Read aloud',playing:'Stop reading (Esc)',empty:'No prose to read.',
    long:'This message is too long to read aloud.',failed:'The local voice is unavailable.'},
  he:{idle:'הקראה בקול',playing:'עצירת ההקראה (Esc)',empty:'אין טקסט להקראה.',
    long:'ההודעה ארוכה מדי להקראה.',failed:'הקול המקומי אינו זמין.'}
}

export function ReadAloud({text,locale}:{text:string,locale:Locale}){
  const [state,setState]=useState<SpeechState>('idle')
  const stop=useRef<(()=>void)|undefined>(undefined)
  const playing=state==='playing'
  const label=labels[locale][state]
  useEffect(()=>{
    setState('idle')
    return ()=>stop.current?.()
  },[text])
  useEffect(()=>{
    if(!playing)return
    const cancel=()=>stop.current?.()
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape')cancel()}
    window.addEventListener('keydown',key)
    window.addEventListener('pagehide',cancel)
    return ()=>{
      window.removeEventListener('keydown',key)
      window.removeEventListener('pagehide',cancel)
    }
  },[playing])
  return <>
    <button type="button" title={playing?label:labels[locale].idle}
      aria-label={playing?label:labels[locale].idle} aria-pressed={playing}
      onClick={()=>{
        if(playing)stop.current?.()
        else stop.current=player.play(text,locale,setState)
      }}>
      {playing?<Square aria-hidden="true"/>:<Volume2 aria-hidden="true"/>}
    </button>
    {!playing&&state!=='idle'&&<span role="status">{label}</span>}
  </>
}
