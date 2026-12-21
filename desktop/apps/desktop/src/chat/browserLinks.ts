import {parse,type DefaultTreeAdapterTypes} from 'parse5'
import type {Files} from './kinds'
import {previewTree} from './projectFiles'

export type UnlinkedAsset={entry:string,asset:string,roots:string[],evidence:string}
type Kind='script'|'style'

const scripts=/\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|\x60(?:[^\x60\\]|\\[\s\S])*\x60?/g
const styles=/\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?/g
const origin='https://local.invalid'

// Follow literal links, never evaluate code. If a reachable file may load
// other sources indirectly, an apparently disconnected file is inconclusive.
function references(source:string,kind:Kind):string[]|undefined{
  const literals:string[]=[],refs:string[]=[]
  let uncertain=false
  const code=source.replace(kind==='script'?scripts:styles,text=>{
    if(text.startsWith('/'))return ' '
    if(text[0]!==text.at(-1)||text.length<2)uncertain=true
    if(kind==='script'&&/<(?:script|link|style)\b|@import\b/i.test(text))uncertain=true
    if(text[0]==='\x60'&&text.includes('${')&&/\bimport\s*\(/.test(text))uncertain=true
    return '"'+(literals.push(text.slice(1,-1))-1)+'"'
  })
  if(uncertain)return
  if(kind==='style'){
    const rest=code.replace(/@import\s*(?:"(\d+)"|url\s*\(\s*(?:"(\d+)"|([./\w?=#~-]+))\s*\))/gi,(_,a,b,c)=>{
      refs.push(c??literals[Number(a??b)])
      return ' '
    })
    if(/@import|\\/i.test(rest))return
  }else{
    // Leave nonliteral import() calls visible to the uncertainty check.
    const rest=code.replace(/\b(?:import\s*\(\s*"(\d+)"\s*\)|(?:import|from)\s*"(\d+)")/g,(_,a,b)=>{
      refs.push(literals[Number(a??b)])
      return ' '
    })
    if(/\b(?:eval|require|importScripts|Worker|SharedWorker|Function|setAttribute|createElementNS|insertAdjacentHTML|createContextualFragment|adoptedStyleSheets|insertRule)\b/.test(rest)||
        /\bimport\s*\(|\b(?:src|href|innerHTML|outerHTML)\s*\+?=(?!=)|\bdocument\s*\.\s*write/.test(rest))return
    for(const match of rest.matchAll(/\bcreateElement\s*\(\s*(?:"(\d+)")?/g)){
      const name=literals[Number(match[1])]
      if(!name||!/^[a-z][\w-]*$/i.test(name)||/^(?:script|link|style|iframe|base)$/i.test(name))return
    }
    if(refs.some(r=>!/^\.{0,2}\//.test(r)))return
  }
  return refs
}

function connected(assets:Files){
  const html=assets['index.html']
  if(html.length>128*1024||/\{\{|\{%|<%|<\?/.test(html))return
  const paths=new Set<string>()
  const roots=new Set<string>()
  const queue:{owner:string,kind:Kind,source:string}[]=[]
  function link(parent:string,ref:string,kind:Kind){
    if(!ref||ref.length>512||!/^[-./\w~]+(?:[?#][^\s\\]*)?$/.test(ref)||ref.startsWith('//'))return false
    const resolved=new URL(ref,origin+'/'+parent)
    const path=resolved.pathname.slice(1)
    if(!Object.hasOwn(assets,path)||!(kind==='style'?/\.css$/i:/\.m?js$/i).test(path))return false
    if(parent==='index.html')roots.add(path)
    if(!paths.has(path)){
      paths.add(path)
      queue.push({owner:path,kind,source:assets[path]})
    }
    return true
  }

  const nodes:DefaultTreeAdapterTypes.Node[]=[parse(html)]
  for(const node of nodes){
    if('childNodes' in node)for(const child of node.childNodes)nodes.push(child)
    if(!('tagName' in node))continue
    const tag=node.tagName
    const attrs=new Map(node.attrs.map(a=>[a.name,a.value]))
    if(['base','template','iframe','object','embed','noscript'].includes(tag)||
      node.attrs.some(a=>/^on\w+$/i.test(a.name)))return
    if(tag==='link'&&attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')){
      if(!link('index.html',attrs.get('href')??'','style'))return
    }
    if(tag!=='script'&&tag!=='style')continue
    const type=attrs.get('type')?.trim().toLowerCase()??''
    if(tag==='script'&&!['','module','text/javascript','application/javascript'].includes(type)){
      if(type==='application/json'||type==='application/ld+json')continue
      return
    }
    if(tag==='script'&&attrs.has('src')){
      if(!link('index.html',attrs.get('src')!,'script'))return
      continue
    }
    const source=node.childNodes.map(c=>'value' in c?c.value:'').join('')
    queue.push({owner:'index.html',kind:tag==='style'?'style':'script',source})
  }
  for(const {owner,kind,source} of queue){
    const refs=references(source,kind)
    if(!refs||refs.some(ref=>!link(owner,ref,kind)))return
  }
  return {paths,roots}
}

// Call only for the current stage's explicitly expected browser assets.
// The surrounding project may contain intentionally independent libraries,
// tests, future files or server code. Never deduce intent from a filename.
export function unlinkedBrowserAssets(files:Files,expected:readonly string[],kind:string):UnlinkedAsset[]{
  if(kind!=='static'||!expected.length)return []
  const view=previewTree(files)
  if(!view||Object.keys(view.assets).filter(p=>/\.html$/i.test(p)).length!==1)return []
  const {root,assets}=view
  const candidates=[...new Set(expected)].filter(path=>
    path.startsWith(root)&&/\.(?:m?js|css)$/i.test(path)&&Object.hasOwn(assets,path.slice(root.length)))
  if(!candidates.length)return []
  const graph=connected(assets)
  if(!graph)return []
  const entry=root+'index.html',roots=[...graph.roots].map(p=>root+p)
  return candidates.filter(path=>!graph.paths.has(path.slice(root.length))).map(asset=>({
    entry,asset,roots,
    evidence:'No static script, stylesheet or import chain from '+entry+' to '+asset+
      '. Check how this feature loads.'+(roots.length?' Linked files include '+roots.slice(0,3).join(', ')+'.':'')
  }))
}
