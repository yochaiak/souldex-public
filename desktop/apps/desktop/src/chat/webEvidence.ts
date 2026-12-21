import type {Message,WebSource} from './kinds'
import {publicAddress} from './researchIntent'

export const maxResearchSources=7
export type WebPage=WebSource & {number:number,host:string}
export type WebReading={pages:WebPage[],index:number}

// Saved conversations may predate the current reader. Never renumber a
// later reference if a page is missing, or take a URL from generated prose.
// Native code separately authorizes public destinations before opening.
export function webPages(message:Message):WebPage[]{
  if(message.role!=='assistant'||!Array.isArray(message.web))return []
  return message.web.slice(0,99).flatMap((page,i)=>{
    if(!page||typeof page.url!=='string'||typeof page.title!=='string'||
      typeof page.text!=='string'||!page.text.trim()||
      !Number.isSafeInteger(page.retrievedAt)||page.retrievedAt<=0||page.retrievedAt>8.64e15)return []
    const url=publicAddress(page.url)
    if(!url)return []
    const host=new URL(url).hostname
    const title=Array.from(page.title.replace(/[\s\p{C}]+/gu,' ').trim()).slice(0,400).join('')||host
    return [{...page,title,url,host,number:i+1}]
  })
}

// Bound both the native results and checkpoints from older installations.
export function savedSources(answer:Message):WebSource[]{
  const pages=webPages(answer)
  if(!pages.length||pages.length>maxResearchSources||pages.length!==answer.web?.length||
    pages.reduce((n,p)=>n+p.text.length,0)>10500)return []
  return pages.map(({url,title,text,retrievedAt})=>({url,title,text,retrievedAt}))
}
