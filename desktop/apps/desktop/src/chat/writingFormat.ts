import {unified} from 'unified'
import markdown from 'remark-parse'
import gfm from 'remark-gfm'
import math from 'remark-math'
import type {RootContent, PhrasingContent} from 'mdast'

type Style={bold?:boolean,italic?:boolean,code?:boolean}
type Run=Style & {text:string}
type Kind='heading'|'subheading'|'paragraph'|'bullet'|'number'|'quote'|'code'|'table'
type Block={kind:Kind,text:string,runs?:Run[],rows?:string[][]}

const parser=unified().use(markdown).use(gfm).use(math,{singleDollarTextMath:true})

// Common scientific notation stays editable in both file types. Preserve
// unsupported formula source verbatim instead of evaluating expressions.
const superscripts='⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'
function formula(source:string){
  return source.replace(/\^\{([+-]?\d+)\}|\^([+-]?\d+)/g,(_,a,b)=>
    [...(a||b)].map(c=>superscripts['0123456789+-'.indexOf(c)]).join(''))
    .replace(/\\times\b/g,'×').replace(/\\cdot\b/g,'·')
}
const encoder=new TextEncoder()

// Convert the Markdown AST to text, never HTML. The renderers consume only
// this typed vocabulary. Links and images cannot trigger I/O during export.
function inline(nodes:PhrasingContent[],style:Style={}):Run[]{
  const result:Run[]=[]
  for(const node of nodes){
    if(node.type==='text')result.push({...style,text:node.value})
    else if(node.type==='inlineMath'){
      const value=formula(node.value)
      result.push({...style,text:value===node.value?'$'+node.value+'$':value})
    }
    else if(node.type==='inlineCode')result.push({...style,code:true,text:node.value})
    else if(node.type==='break')result.push({text:'\n'})
    else if(node.type==='image'||node.type==='imageReference')result.push({...style,text:node.alt??''})
    else if(node.type==='footnoteReference')result.push({text:'['+node.identifier+']'})
    else if(node.type==='html'||node.type==='delete')throw Error('writing_markup')
    else if('children' in node){
      const nested=inline(node.children,{...style,...(node.type==='strong'?{bold:true}:node.type==='emphasis'?{italic:true}:{})})
      result.push(...nested)
      if(node.type==='link'&&/^https?:\/\//i.test(node.url)&&node.url!==nested.map(r=>r.text).join(''))
        result.push({text:' ('+node.url+')'})
    }
  }
  return result
}

export function writingBlocks(body:string):Block[]{
  if(!body.trim()||encoder.encode(body).length>96*1024||/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(body))throw Error('writing_text')
  const blocks:Block[]=[]
  function emit(nodes:RootContent[],as?:Kind){
    for(const node of nodes){
      if(node.type==='heading'||node.type==='paragraph'){
        const kind=as??(node.type==='heading'?(node.depth<=2?'heading':'subheading'):'paragraph')
        const runs=inline(node.children)
        const text=runs.map(run=>run.text).join('')
        if(text.trim())blocks.push({kind,text,...(runs.some(r=>r.bold||r.italic||r.code)?{runs}:{})})
      }else if(node.type==='blockquote')emit(node.children,'quote')
      else if(node.type==='math')blocks.push({kind:'paragraph',text:formula(node.value)})
      else if(node.type==='code')blocks.push({kind:'code',text:node.value})
      else if(node.type==='list'){
        for(const item of node.children){
          const at=blocks.length
          emit(item.children,node.ordered?'number':'bullet')
          if(typeof item.checked==='boolean'&&blocks[at]){
            const marker=item.checked?'[x] ':'[ ] '
            blocks[at].text=marker+blocks[at].text
            blocks[at].runs?.unshift({text:marker})
          }
        }
      }else if(node.type==='table'){
        const rows=node.children.map(row=>row.children.map(c=>inline(c.children).map(r=>r.text).join('')))
        const width=Math.max(...rows.map(r=>r.length))
        if(!width||width>12||rows.length>100)throw Error('writing_table')
        for(const row of rows)while(row.length<width)row.push('')
        blocks.push({kind:'table',text:'',rows})
      }else if(node.type==='footnoteDefinition')emit(node.children,'quote')
      else if(node.type==='html')throw Error('writing_markup')
    }
  }
  emit(parser.parse(body).children)
  if(!blocks.length||blocks.length>512||blocks.some(b=>encoder.encode(b.text).length>65536||(b.runs?.length??0)>512)||
    encoder.encode(JSON.stringify(blocks)).length>510*1024)throw Error('writing_limit')
  return blocks
}

export function splitDocument(raw:string){
  const source=raw.trim().replace(/^\x60{3}(?:markdown|md)\s*\n([\s\S]+)\n\x60{3}$/i,'$1').trim()
  const first=source.match(/^#\s+([^\r\n]+)\r?\n+/)
  if(!first)throw Error('writing_title')
  const title=first[1].replace(/\*\*|__|\x60/g,'').trim()
  const body=source.slice(first[0].length).trim()
  if(!title||title.length>180||/[\p{C}]/u.test(title)||!body)throw Error('writing_title')
  return {title,body,blocks:writingBlocks(body)}
}

// Check numbers at the same positions, including sign, decimals and units
// like percent. An unchanged bag of numbers would miss swapped columns.
export function sameTableValues(before:string,after:string){
  const data=(body:string)=>writingBlocks(body).flatMap(block=>block.rows?
    [block.rows.map(row=>row.map(cell=>cell.match(/[+−-]?\d+(?:[.,]\d+)*%?/g)??[]))]:[])
  const was=data(before)
  return was.length===0||JSON.stringify(was)===JSON.stringify(data(after))
}
