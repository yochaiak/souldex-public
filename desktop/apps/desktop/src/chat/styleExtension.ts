import {bytes,safeText} from './projectFiles'

// Only operate on closed source. Mask strings and comments before looking
// at delimiters. The original stylesheet never passes through this lexer
// on its way to disk.
function structure(source:string){
  const text=source.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'/g,
    token=>token.startsWith('/')?'':'_').trim()
  if(!text.endsWith('}')||/["'\\]|\/\*|\*\//.test(text))return
  const close:string[]=[]
  for(const c of text){
    if(c==='{'||c==='('||c==='[')close.push(c==='{'?'}':c==='('?')':']')
    if((c==='}'||c===')'||c===']')&&close.pop()!==c)return
  }
  if(!close.length)return text
}

// Use a deliberately small subset of CSS for appends. Every selector in
// a group must have a positive binding to the observed markup. A class
// nested in :not(...) alone does not constrain the matched elements.
function scopedRules(text:string,layout:string){
  const names=new Set(layout.match(/[.#][\w-]+/g)??[])
  const tags=new Set(Array.from(layout.matchAll(/^ *([a-z][\w-]*)/gm),m=>m[1]))
  const scoped=(selector:string)=>{
    const plain=selector.replace(/\[[^\]]*\]|\([^()]*\)/g,'').trim()
    if(!plain||/[{};@<]|[>+~,]$|^:root\b/.test(plain))return false
    const anchors=plain.match(/[.#][\w-]+/g)??[]
    if(anchors.length)return anchors.some(s=>names.has(s))
    const tag=/^([a-z][\w-]*)\b/.exec(plain)?.[1]
    return !!tag&&tag!=='body'&&tag!=='html'&&tags.has(tag)
  }
  const groups:number[]=[]
  let rules=0,start=0,inRule=false
  for(const mark of text.matchAll(/[{}]/g)){
    const body=text.slice(start,mark.index).trim()
    start=mark.index+1
    if(mark[0]==='{'){
      if(inRule||!body||body.includes(';'))return false
      if(/^@(media|supports|container)(?=\s|\()[^@]+$/i.test(body))groups.push(rules)
      else{
        if(body.includes('@')||!body.split(',').every(scoped))return false
        inRule=true
      }
    }else if(inRule){
      const declarations=body.split(';').map(s=>s.trim()).filter(Boolean)
      if(!declarations.length||declarations.some(s=>!/^(?:--[\w-]+|-?[a-z][\w-]*)\s*:\s*[^\s:{};][^:{};]*$/i.test(s)))
        return false
      rules++
      inRule=false
    }else if(body||!groups.length||groups.pop()===rules)return false
  }
  return !inRule&&!groups.length&&rules>0
}

const resources=/(?:url|src|image(?:-set)?|cross-fade|paint|element|expression)\s*\(|@(?:import|font-face|namespace|charset)\b|(?:https?|file|data|blob|javascript)\s*:\/\//i

export function styleExtension(source:string,layout:string){
  if(!layout.trim()||layout.trim()==='body')return
  const prior=structure(source)
  if(!prior)return
  const properties=new Set(Array.from(prior.matchAll(/(?:^|[;{])\s*(--[\w-]{1,56})\s*:/g),m=>m[1]))
  const variables=[...properties].slice(0,24).join(', ').slice(0,420)
  return {
    context:'Observed markup hierarchy (partial)\n'+layout+
      (variables?'\nExisting CSS custom properties\n'+variables:''),
    append(raw:string){
      const fragment=raw.trim()
      if(!fragment||bytes(fragment)>8192||!safeText(fragment)||fragment.includes('\\'))return
      const text=structure(fragment)
      if(!text||resources.test(text)||resources.test(fragment)||prior.includes(text)||text.includes(prior)||
         !scopedRules(text,layout))return
      const eol=source.includes('\r\n')?'\r\n':'\n'
      return source+(source.endsWith('\n')?'':eol)+fragment.replace(/\r?\n/g,eol)+eol
    }
  }
}
