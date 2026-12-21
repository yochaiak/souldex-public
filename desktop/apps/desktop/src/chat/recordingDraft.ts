import type {Attachment,TranscriptRead} from './kinds'

export type SpeechCue={startMs:number,endMs:number,text:string}
export type RecordingText={text:string,cues?:SpeechCue[]}
export type TranscriptMode='message'|'attachment'

const pad=(n:number)=>String(n).padStart(2,'0')
const size=(value:string)=>new TextEncoder().encode(value).length
const invalid=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u
export function stamp(ms:number){
  return pad(Math.floor(ms/60000))+':'+pad(Math.floor(ms/1000)%60)+'.'+String(ms%1000).padStart(3,'0')
}

export function parseStamp(value:string){
  const match=/^(\d{1,2}):([0-5]\d)(?:[.,](\d{1,3}))?$/u.exec(value.trim())
  if(!match)return
  return (60*Number(match[1])+Number(match[2]))*1000+Number((match[3]??'').padEnd(3,'0'))
}

function cuePrefix(startMs:number,endMs:number){return '['+stamp(startMs)+' – '+stamp(endMs)+'] '}

function checkedCues(cues:SpeechCue[]|undefined,text:string){
  if(!Array.isArray(cues)||!cues.length||cues.length>4096)return
  let previous=0
  const rows:string[]=[],timings:TranscriptRead['cues']=[]
  for(const cue of cues){
    if(!cue||typeof cue.text!=='string'||!cue.text.trim()||invalid.test(cue.text)||!Number.isSafeInteger(cue.startMs)||
      !Number.isSafeInteger(cue.endMs)||cue.startMs<previous||cue.endMs<=cue.startMs||cue.endMs>900000)return
    previous=cue.endMs
    const recognized=cue.text.trim().replace(/\s+/gu,' ')
    rows.push(cuePrefix(cue.startMs,cue.endMs)+recognized)
    timings.push({startMs:cue.startMs,endMs:cue.endMs})
  }
  if(cues.map(cue=>cue.text.trim()).join(' ').replace(/\s+/gu,' ')!==text.replace(/\s+/gu,' ')||size(rows.join('\n'))>256*1024)return
  return {rows,timings}
}

// Preserve the literal transcript. Include time ranges only when every cue
// fits the completed recording and represents the same recognized words.
export function transcriptDraft(recording:RecordingText,mode:TranscriptMode){
  const text=typeof recording.text==='string'?recording.text.trim():''
  if(!text||size(text)>128*1024||invalid.test(text))return
  return mode==='message'?text:checkedCues(recording.cues,text)?.rows.join('\n')??text
}

export function transcriptAttachment(recording:RecordingText,name:string):Attachment|undefined{
  const text=transcriptDraft(recording,'message')
  if(!text)return
  const cues=checkedCues(recording.cues,text)
  if(!cues)return {name,text}
  const timed=cues.rows.join('\f')
  return {name,text:timed,format:'transcript',bytes:size(timed),transcriptRead:{cues:cues.timings}}
}

// Journal references only qualify when every saved section and range agree.
export function transcriptReadFor(file:Attachment|undefined):TranscriptRead|undefined{
  if(file?.format!=='transcript'||!Array.isArray(file.transcriptRead?.cues)||typeof file.text!=='string'||size(file.text)>256*1024)return
  const {cues}=file.transcriptRead,sections=file.text.split('\f')
  if(!cues.length||cues.length>4096||cues.length!==sections.length)return
  let previous=0
  for(const [i,cue] of cues.entries()){
    if(!cue||!Number.isSafeInteger(cue.startMs)||!Number.isSafeInteger(cue.endMs)||cue.startMs<previous||
      cue.endMs<=cue.startMs||cue.endMs>900000)return
    const prefix=cuePrefix(cue.startMs,cue.endMs),section=sections[i]
    if(!section.startsWith(prefix)||!section.slice(prefix.length).trim()||invalid.test(section))return
    previous=cue.endMs
  }
  return file.transcriptRead
}
