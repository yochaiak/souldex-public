import {studio,uid} from './tools'
import type {WebSource} from './kinds'

type Hit={url:string,title:string,snippet:string}
type Page=WebSource & {links:{url:string,title:string}[]}

// The native reader accepts only a search string or one URL. It never
// receives the chat, model prompt, workspace path, or browser state.
async function request<T>(op:'web_search'|'web_read',value:string,signal:AbortSignal){
  signal.throwIfAborted()
  const id=uid()
  const stop=()=>void studio({op:'web_stop',id}).catch(()=>{})
  signal.addEventListener('abort',stop,{once:true})
  try{
    const response=await studio<T>({op,id,value})
    signal.throwIfAborted()
    return response
  }finally{
    signal.removeEventListener('abort',stop)
  }
}
export const webSearch=(query:string,signal:AbortSignal)=>request<Hit[]>('web_search',query,signal)
export const webRead=(url:string,signal:AbortSignal)=>request<Page>('web_read',url,signal)
export const openWebSource=(url:string)=>studio<void>({op:'web_open',id:uid(),value:url})
