import {parse,type DefaultTreeAdapterTypes} from 'parse5'
import type {Files} from './kinds'
import {bytes} from './projectFiles'

type Node=DefaultTreeAdapterTypes.Node
const structural=/^(?:body|main|section|article|aside|nav|footer|header|dialog|form|fieldset|table|ul|ol|h[1-3]|output|textarea|input|button|label|select|canvas|iframe)$/
const identifier=/^[a-zA-Z_][\w-]{0,53}$/

// CSS generation needs real parent/child relationships and class names.
// Never fetch a linked resource or send the text, form values or raw URL.
export function layoutOutline(files:Files,stylesheet:string,budget=1120){
  if(!stylesheet.endsWith('.css')||budget<1)return ''
  const pages=Object.entries(files).filter(([p,t])=>/\.html?$/i.test(p)&&bytes(t)<=128*1024)
  if(!pages.length||pages.length>8)return ''
  const basename=stylesheet.split('/').at(-1)!
  const output=new Set<string>()
  let left=budget
  for(const [,body] of pages){
    if(pages.length>1&&!body.includes(basename))continue
    const tree=parse(body)
    const pending:{node:Node,depth:number}[]=[{node:tree,depth:0}]
    while(pending.length&&left>0){
      const {node,depth}=pending.pop()!
      let childDepth=depth
      if('tagName' in node){
        const tag=node.tagName
        if(/^(?:svg|template|head|script|style|noscript|option)$/.test(tag))continue
        const attr=(key:string)=>node.attrs.find(a=>a.name===key)?.value??''
        const id=attr('id')
        const names=attr('class').split(/\s+/).filter(n=>identifier.test(n)).slice(0,5)
        if(identifier.test(tag)&&(structural.test(tag)||identifier.test(id)||names.length)){
          const line=' '.repeat(Math.min(depth,8))+tag+(identifier.test(id)?'#'+id:'')+names.map(n=>'.'+n).join('')
          if(!output.has(line)&&bytes(line)+1<=left){
            output.add(line)
            left-=bytes(line)+1
          }
          childDepth++
        }
      }
      if('childNodes' in node){
        for(let i=node.childNodes.length-1;i>=0;i--)pending.push({node:node.childNodes[i],depth:childDepth})
      }
    }
  }
  return [...output].join('\n')
}
