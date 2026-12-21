import {unified} from 'unified'
import markdown from 'remark-parse'
import gfm from 'remark-gfm'
import type {RootContent} from 'mdast'
import type {Locale} from './kinds'

type Fragment={language:Locale,text:string}
type Request=({op:'speech',id:string}&Fragment)|{op:'speech_stop',id:string}
export type SpeechState='idle'|'playing'|'empty'|'long'|'failed'
const parser=unified().use(markdown).use(gfm)
const maxLength=420
const maxSource=64*1024

// Walk visible prose. A link's label is text, its destination is private.
// Do not feed code blocks, invisible markup or command delimiters to say.
function prose(node:RootContent):string{
  if(node.type==='text'||node.type==='inlineCode')return node.value
  if(node.type==='break')return '\n'
  if(node.type==='delete'||node.type==='footnoteDefinition')return ''
  if(!('children' in node))return ' '
  const text=node.children.map(prose).join('')
  if(node.type==='tableCell')return text+' '
  return ['heading','paragraph','tableRow'].includes(node.type)?text+'\n':text
}

export function fragments(source:string,locale:Locale):Fragment[]{
  if(source.length>maxSource||new TextEncoder().encode(source).length>maxSource)throw Error('speech_limit')
  const text=parser.parse(source).children.map(prose).join('')
    .replace(/\[\[[^\]]*\]\]|\[(?:S|Q)\d+\]/giu,'')
    .replace(/(?:https?:\/\/|www\.)\S+/giu,'')
    .replace(/[\[\]\p{Cf}]/gu,'')
  const result:Fragment[]=[]
  for(const line of text.split(/(?<=[.!?])\s+|[\r\n]+/u)){
    const value=line.replace(/[\p{C}\s]+/gu,' ').replace(/ +([.,!?])/gu,'$1').trim()
    if(!/[\p{L}\p{N}]/u.test(value))continue
    const hebrew=value.match(/\p{Script=Hebrew}/gu)?.length??0
    const english=value.match(/\p{Script=Latin}/gu)?.length??0
    const language=hebrew>english?'he':english>hebrew?'en':locale
    let part=''
    function emit(){
      if(!part)return
      if(result.length>=256)throw Error('speech_limit')
      result.push({language,text:part})
      part=''
    }
    for(const word of value.split(' ')){
      if(part.length+word.length+1>maxLength)emit()
      if(part)part+=' '
      for(const letter of word){
        if(part.length+letter.length>maxLength)emit()
        part+=letter
      }
    }
    emit()
  }
  return result
}

// One shared queue lets an interrupted native request finish shutting down
// before the next message starts. Each fragment has a fresh cancellation ID.
export class SpeechPlayer{
  private pending=Promise.resolve()
  private cancel?:()=>void
  constructor(private send:(request:Request)=>Promise<unknown>,private uid:()=>string){}

  play(text:string,locale:Locale,update:(state:SpeechState)=>void){
    this.cancel?.()
    let parts:Fragment[]
    try{parts=fragments(text,locale)}
    catch(error){
      update(error instanceof Error&&error.message==='speech_limit'?'long':'failed')
      return
    }
    if(!parts.length){update('empty');return}
    let id:string|undefined
    let done=false
    const finish=(state:SpeechState)=>{
      if(done)return
      done=true
      this.cancel=undefined
      update(state)
    }
    const stop=()=>{
      if(done)return
      if(id)void this.send({op:'speech_stop',id}).catch(()=>{})
      finish('idle')
    }
    this.cancel=stop
    update('playing')
    this.pending=this.pending.then(async()=>{
      try{
        for(const part of parts){
          if(done)return
          id=this.uid()
          await this.send({op:'speech',id,...part})
          id=undefined
        }
        finish('idle')
      }catch{finish('failed')}
    })
    return stop
  }
}
