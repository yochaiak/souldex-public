import { Children, isValidElement, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Link2, X } from 'lucide-react'
import ReactMarkdown, { type Components } from 'react-markdown'
import type {Root,Parent,RootContent} from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import './markdown.css'

type Language = 'en' | 'he'

export async function copyText(value: string, anchor: HTMLElement, current:()=>boolean=()=>true) {
  if(!current())throw Error('copy_cancelled')
  try {
    await navigator.clipboard.writeText(value)
    if(!current())throw Error('copy_cancelled')
    return
  } catch {
    if(!current())throw Error('copy_cancelled')
    // Clipboard API permission varies across embedded webviews.
    const field = document.createElement('textarea')
    field.className = 'sdClipboard'
    field.value = value
    field.readOnly = true
    const before = document.activeElement
    ;(anchor.closest('dialog') ?? document.body).append(field)
    try {
      field.select()
      if (!current()||!document.execCommand('copy')) throw new Error()
    } finally {
      field.remove()
      if (before instanceof HTMLElement) before.focus({preventScroll:true})
    }
  }
}

export function CopyButton({text, locale, label, showLabel = false, children}: {
  text:string|(()=>string); locale:Language; label:string; showLabel?:boolean; children?:ReactNode
}) {
  const [state, set] = useState<'idle'|'copied'|'failed'>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const he = locale === 'he'
  const description = state === 'idle' ? label : state === 'copied' ?
    (he ? 'הועתק' : 'Copied') : (he ? 'ההעתקה נכשלה' : 'Copy failed')
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : children ? Link2 : Copy
  return <button type="button" className={children ? 'sdLink' : 'sdCopy'} aria-label={description}
    title={children && state === 'idle' && typeof text==='string' ? text : description} onClick={async event => {
      try { await copyText(typeof text==='string'?text:text(), event.currentTarget); set('copied') }
      catch { set('failed') }
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => set('idle'), 2000)
    }}>
    {children}<Icon size={children ? 14 : 16} aria-hidden="true"/>
    {showLabel && <span>{description}</span>}
    {state !== 'idle' && <span className="sdVisuallyHidden" role="status">{description}</span>}
  </button>
}

function plain(children: ReactNode): string {
  return Children.toArray(children).map(node => isValidElement<{children?:ReactNode}>(node)
    ? plain(node.props.children) : String(node)).join('')
}

// Models use both dollar-delimited math and LaTeX bracket delimiters.
// Leave fenced and inline code untouched.
function mathDelimiters(text:string) {
  if (!text.includes('\\(') && !text.includes('\\[')) return text
  const parts = text.split(/(^ {0,3}(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?:\x60{3,}|~{3,})[ \t]*$|(?![\s\S]))|\x60+[^\x60\n]*\x60+)/gm)
  return parts.map((part, i) => i%2 ? part : part
    .replace(/\\\[(.*?)\\\]/gs, (_, s:string) => '\n\n$$\n'+s+'\n$$\n\n')
    .replace(/\\\((.*?)\\\)/g, (_, s:string) => '$'+s+'$')).join('')
}

type Citation=(n:number)=>ReactNode

// Transform ordinary prose only. Code, math, user links and attributes
// retain their original text. The reader resolves IDs within one answer.
function referenceLinks(){
  return (tree:Root)=>{
    function visit(node:Parent){
      const next:RootContent[]=[]
      for(const child of node.children){
        if(child.type!=='text'){
          if('children' in child&&child.type!=='link'&&child.type!=='linkReference')visit(child)
          next.push(child)
          continue
        }
        let start=0
        for(const m of child.value.matchAll(/\[S([1-9]\d?)\]/g)){
          if(m.index>start)next.push({type:'text',value:child.value.slice(start,m.index)})
          next.push({type:'link',url:'#sd-passage-'+m[1],children:[{type:'text',value:m[0]}]})
          start=m.index+m[0].length
        }
        if(!start)next.push(child)
        else if(start<child.value.length)next.push({type:'text',value:child.value.slice(start)})
      }
      node.children=next
    }
    visit(tree)
  }
}

function elements(locale:Language,cite?:Citation): Components {
  const he = locale === 'he'
  return {
    p: ({children}) => <p dir="auto">{children}</p>,
    h1: ({children}) => <h2 dir="auto">{children}</h2>,
    h2: ({children}) => <h3 dir="auto">{children}</h3>,
    h3: ({children}) => <h4 dir="auto">{children}</h4>,
    h4: ({children}) => <h5 dir="auto">{children}</h5>,
    h5: ({children}) => <h6 dir="auto">{children}</h6>,
    li: ({children, className}) => <li className={className} dir="auto">{children}</li>,
    ol: ({children,start}) => <ol start={start} dir="auto">{children}</ol>,
    ul: ({children}) => <ul dir="auto">{children}</ul>,
    blockquote: ({children}) => <blockquote dir="auto">{children}</blockquote>,
    // No auto-fetching images or navigating the privileged desktop webview.
    img: ({alt}) => <span className="sdImageAlt" dir="auto">{alt || (he ? 'תמונה' : 'Image')}</span>,
    a: ({children,href}) => {
      const ref=href?.match(/^#sd-passage-([1-9]\d?)$/)
      if(cite&&ref&&plain(children)==='[S'+ref[1]+']')return <>{cite(Number(ref[1]))}</>
      return href && /^https?:\/\//i.test(href)
      ? <CopyButton locale={locale} text={href} label={(he ? 'העתקת קישור ל־' : 'Copy link to ')+plain(children)}>
          {children}
        </CopyButton>
      : <span>{children}</span>
    },
    table: ({children}) => <div className="sdTable" role="region" tabIndex={0}
      aria-label={he ? 'טבלה' : 'Table'} dir="auto"><table>{children}</table></div>,
    th: ({children}) => <th scope="col" dir="auto">{children}</th>,
    td: ({children}) => <td dir="auto">{children}</td>,
    code: ({children, className}) => <code dir="ltr" className={className}>{children}</code>,
    pre: ({children}) => {
      const language = isValidElement<{className?:string}>(children) ?
        children.props.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1] : undefined
      const code = plain(children).replace(/\n$/, '')
      if(language==='source-record')return <blockquote className="sdSourceRecord" dir="auto"><p>{code}</p></blockquote>
      const name = language || (he ? 'קוד' : 'Code')
      return <figure className="sdCode">
        <figcaption><bdi>{name}</bdi><CopyButton text={code} locale={locale} showLabel
          label={he ? 'העתקת קוד' : 'Copy code'}/></figcaption>
        <pre dir="ltr" tabIndex={0} aria-label={name}><code>{code}</code></pre>
      </figure>
    },
  }
}

export const Markdown = memo(function Markdown({text, locale,cite}: {text:string;locale:Language;cite?:Citation}) {
  const components = useMemo(() => elements(locale,cite), [locale,cite])
  return <div className="sdMarkdown">
    <ReactMarkdown skipHtml components={components}
      remarkPlugins={cite?[remarkGfm,remarkMath,referenceLinks]:[remarkGfm,remarkMath]}
      rehypePlugins={[[rehypeKatex, {trust:false,maxExpand:250,maxSize:10,strict:'ignore'}]]}>
      {mathDelimiters(text)}
    </ReactMarkdown>
  </div>
})
