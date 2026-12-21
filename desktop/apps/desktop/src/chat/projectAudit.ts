import type {Files} from './kinds'

// Advisory only. Look for concrete source signals without loading a module,
// resolving external dependencies or trusting a comment as an instruction.
const maxWarnings=5
const encoder=new TextEncoder()
function label(name:string){
  name=name.replace(/[\p{C}\u2028\u2029]/gu,'?')
  const bytes=encoder.encode(name)
  if(bytes.length<=68)return name
  return '…'+new TextDecoder().decode(bytes.subarray(-62)).replace(/^\uFFFD+/,'')
}

const extensions=['.js','.mjs','.cjs','.ts','.mts','.cts','.jsx','.tsx','.d.ts','.json']
function localSource(files:Files,source:string,relative:string){
  const parts=source.split('/').slice(0,-1)
  for(const part of relative.split('/')){
    if(!part||part==='.')continue
    if(part==='..'){
      if(!parts.length)return false
      parts.pop()
    }else parts.push(part)
  }
  const path=parts.join('/')
  const has=(name:string)=>Object.hasOwn(files,name)
  if(has(path)||has(path+'/package.json')||
    extensions.some(ext=>has(path+ext)||has(path+'/index'+ext)))return true
  // TypeScript often spells the emitted .js extension in source imports.
  const stem=path.replace(/\.[cm]?jsx?$/i,'')
  return stem!==path&&extensions.some(ext=>has(stem+ext))
}

const unfinished=/^(?:not (?:yet )?implemented|unimplemented|to be implemented)\b/i
const marker=/^(?:(?:todo|fixme)\b[\s:.-]*(?:implement|finish|wire up)\b|(?:(?:this is )?(?:an? )?(?:intentional(?:ly)? )?stub)(?:\s+for\b|\s*[:.-]|$)|.{0,60}\b(?:logic|implementation|code|functionality) (?:goes|will go) here\b)/i
const illustrative=/(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|examples?|samples?|docs?|mocks?|readme|conftest)(?:[\/._-]|$)|[._-](?:test|spec|example|sample|mock)\.[^.]+$/i

function declaresGap(raw:string){
  const text=raw.slice(0,512).replace(/^\s*\*\s?/gm,'').replace(/\s+/g,' ').trim().toLowerCase()
  if(!text||/\b(?:examples?|test doubles?|fixtures?|unit tests?|for testing|(?:in|for) tests?|test[ -]only)\b/.test(text))return false
  if(unfinished.test(text)||marker.test(text)||/\b(?:logic|functionality|implementation) (?:is )?(?:not (?:yet )?implemented|deferred (?:until|to) production)\b/.test(text))return true
  // A simulation can itself be the intended product. Look for an explicit
  // substitute for an integration, never the mere presence of those words.
  if(/\b(?:never|no|not|avoid|without|do not|don't) (?:a |the )?(?:simulat|mock|fake)/.test(text))return false
  if(/^(?:this |we |this is |using |use )?(?:an? )?(?:simulat(?:e[ds]?|ing)|mock(?:s|ed|ing)?|fake|dummy) (?:an? |the )?(?:external |remote |real |actual )?(?:api|backend|service|(?:network|server|http|database) (?:calls?|requests?|responses?|queries|connection))\b/.test(text))return true
  if(/\b(?:api|backend|service|implementation) is (?:currently |only )?(?:mocked|simulated)\b/.test(text))return true
  const service=/\b(?:api|service|backend|network|database|server|provider|integration|implementation|logic)\b/.test(text)
  const substitute=/\b(?:simulat(?:e[ds]?|ion|ing)|mock(?:ed|ing|s)?|fake|placeholder|stub)\b/.test(text)
  const contrast=/\b(?:in reality|in production|(?:real|actual|production) (?:app|application|system|environment|setting|implementation|version)|production (?:uses?|calls?|would|requires?))\b/.test(text)
  const operation=/\b(?:calls?|connects?|invokes?|executes?|integrates?|uses?|queries|replace|requires?)\b/.test(text)
  if(substitute&&contrast&&(service||operation||/\bproduction\b.{0,50}\bwould\b/.test(text)))return true
  if(!service)return false
  if(substitute&&/\b(?:instead of|in place of|rather than|replace (?:this|with)|no (?:real|actual))\b/.test(text))return true
  return contrast&&/\b(?:would|replace|implement|connect to|will need to)\b/.test(text)
}

// Keep only whether a string contains a marker. It counts as a docstring
// solely in first-statement position, never in an assignment or a return.
const pythonTokens=/#[^\r\n]*|("""|''')(?:(?!\1)[^\\]|\\[\s\S])*\1?|"(?:[^"\\\r\n]|\\[\s\S])*"?|'(?:[^'\\\r\n]|\\[\s\S])*'?/g
function pythonAudit(source:string,warn:(message:string)=>void){
  let pending=false,empty=false
  const masked=source.replace(pythonTokens,(raw,fence:string|undefined)=>{
    if(raw.startsWith('#')){
      if(declaresGap(raw.slice(1)))pending=true
      return ''
    }
    const n=fence?3:1
    return declaresGap(raw.slice(n,-n))?'"pending"':'""'
  })
  // Collapse a simple multiline parameter list without consuming bodies.
  const lines=masked.replace(/^([ \t]*(?:async +)?def +\w+\s*\()[^()]{0,1024}\)/gm,'$1)')
    .split(/\r?\n/).map(line=>line.trimEnd()).filter(Boolean)
  const doc=/^[ru]?"(pending)?"$/i
  const stub=/^(?:pass|\.\.\.|raise NotImplementedError(?:\(.*\))?)$/
  if(doc.exec(lines[0])?.[1])pending=true
  let protocolIndent=-1
  for(const [i,line] of lines.entries()){
    const indent=line.search(/\S/)
    if(indent<=protocolIndent)protocolIndent=-1
    if(/^\s*class \w+\([^)]*\bProtocol\b/.test(line))protocolIndent=indent
    const header=/^\s*(?:async +)?(def|class) +\w+.*:\s*(.*)$/.exec(line)
    if(!header||protocolIndent>=0||/@(?:\w+\.)?(?:abstractmethod|overload)\b/.test(lines[i-1]))continue
    if(header[2]){
      if(doc.exec(header[2])?.[1])pending=true
      if(header[1]==='def'&&stub.test(header[2]))empty=true
      continue
    }
    let j=i+1
    if(!lines[j]||lines[j].search(/\S/)<=indent)continue
    const first=doc.exec(lines[j].trim())
    if(first){
      if(first[1])pending=true
      j++
    }
    if(header[1]==='def'&&lines[j]&&lines[j].search(/\S/)>indent&&
      (!lines[j+1]||lines[j+1].search(/\S/)<=indent)&&
      stub.test(lines[j].trim()))empty=true
  }
  if(pending)warn('Comment or docstring marks unfinished implementation')
  if(empty)warn('Empty or explicitly unimplemented function body')
}

// Consume even a truncated literal in one pass. Avoid retrying at every
// escaped quote when a long generated string has no closing delimiter.
const literals=/\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?/g
const emptyClick=/(?:\.onclick\s*=|\baddEventListener\s*\(\s*"click"\s*,)\s*(?:async\s+)?(?:function\s*\(\s*(?:[\w$]+\s*)?\)|(?:[\w$]+|\(\s*(?:[\w$]+\s*)?\))\s*=>)\s*\{\s*\}/

export type MissingInputBinding={script:string;markup:string;selector:string;line:number;evidence:string}

// Resolve an explicit local script reference. A public root may be served
// from the page directory or a static directory. Never guess by basename.
function linkedScript(files:Files,page:string,src:string){
  const path=src.split(/[?#]/,1)[0]
  if(!/^(?!\/\/)[\w./-]{1,200}\.m?js$/i.test(path))return
  const parts=path.startsWith('/')?[]:page.split('/').slice(0,-1)
  for(const part of path.split('/')){
    if(!part||part==='.')continue
    if(part==='..'){if(!parts.pop())return}
    else parts.push(part)
  }
  const local=parts.join('/')
  const dirs=path.startsWith('/')?['',page.slice(0,page.lastIndexOf('/')+1),'public/','static/']:['']
  const found=[...new Set(dirs.map(d=>d+local))].filter(p=>Object.hasOwn(files,p))
  if(found.length===1&&!illustrative.test(found[0]))return found[0]
}

// A frozen fill step may warrant an explicitly uncertain hint on a dynamic
// page. A label, partial selector or unrelated lookup cannot opt into it.
export function missingInputBindings(files:Files,plannedSelectors:readonly string[]=[]):MissingInputBinding[]{
  const planned=new Set(plannedSelectors.filter(s=>/^#[a-zA-Z_][\w-]{0,63}$/.test(s)))
  const pages=Object.keys(files).filter(p=>!illustrative.test(p)&&/\.(?:html?|jinja2?|ejs|hbs|pug|vue|svelte|[jt]sx)$/i.test(p))
  if(pages.length!==1||!/\.html?$/i.test(pages[0]))return []
  const markup=pages[0],html=files[markup]
  if(html.length>128*1024)return []
  let dynamic=/\{\{|\{%|<%|<\?/.test(html)
  const ids=new Set<string>(),inputs:string[]=[]
  const scripts:{path:string;source:string;offset:number}[]=[]
  // Consume complete tags and attributes, including '>' inside quotes.
  const tags=/<!--[\s\S]*?(?:-->|$)|<([a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi
  let match
  while((match=tags.exec(html))){
    const tag=match[1]?.toLowerCase()
    if(!tag)continue
    if(tag==='base')return []
    if(['template','iframe','noscript'].includes(tag))dynamic=true
    const attrs=new Map<string,string>()
    for(const attr of match[2].matchAll(/\s([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)){
      const key=attr[1].toLowerCase(),value=attr[2]??attr[3]??attr[4]
      if(attrs.has(key))return []
      attrs.set(key,value)
    }
    const id=attrs.get('id')
    if(id){
      if(id.includes('&'))return []
      if(/[{}]/.test(id))dynamic=true
      ids.add(id)
      if(/^(input|textarea|select)$/.test(tag)&&/^[\w-]{1,40}$/.test(id)&&inputs.length<5)inputs.push('#'+id)
    }
    if(!['script','style','title','textarea','iframe','noscript'].includes(tag))continue
    const offset=tags.lastIndex
    const end=new RegExp('</'+tag+'\\s*>','ig')
    end.lastIndex=offset
    const close=end.exec(html)
    if(!close)return []
    tags.lastIndex=end.lastIndex
    if(tag!=='script'||!['','text/javascript','application/javascript','module'].includes(attrs.get('type')??''))continue
    if(attrs.has('src')){
      const src=attrs.get('src')!
      // Remote scripts cannot load under the preview policy. Only the
      // previously planned IDs can still generate a qualified local hint.
      if(planned.size&&/^(?:https?:)?\/\//i.test(src)){dynamic=true;continue}
      const path=linkedScript(files,markup,src)
      if(!path)return []
      scripts.push({path,source:files[path],offset:0})
    }else scripts.push({path:markup,source:html.slice(offset,close.index),offset})
    if(scripts.length>12)return []
  }
  const uncertain=new Set<string>(),reads=new Map<string,{script:string;position:number}>()
  for(const {path,source,offset} of scripts){
    if(source.length>128*1024)return []
    // Keep positions and literal ID arguments only. Any other lookup of
    // that ID may be a guard or fallback; suppress it across all scripts.
    const code=source.replace(literals,s=>/^(['"])#?[\w-]{1,64}\1$/.test(s)?s:' '.repeat(s.length))
    if(/\b(?:import|eval)\b|\bdocument\b(?!\s*\.)/.test(code))return []
    if(/\b(?:createElement\w*|insertAdjacentHTML|createContextualFragment|setAttribute|document\s*\.\s*write\w*)\b|\.\s*(?:id|innerHTML|outerHTML)\s*\+?=(?!=)/.test(code))dynamic=true
    if(dynamic&&!planned.size)return []
    // Respect explicit dynamic definitions of this ID, including attributes
    // in a string template. Keep unrelated list rendering independent.
    for(const def of source.matchAll(/(?:\bid\s*[:=]\s*|['"]id['"]\s*[:,]\s*)['"\x60]?([\w-]{1,64})/gi))
      uncertain.add(def[1])
    const lookup=/(?<![\w$./])document\s*\.\s*(getElementById|querySelector)\s*\(\s*(['"])(#?[\w-]{1,64})\2\s*\)/g
    for(const m of code.matchAll(lookup)){
      if((m[1]==='querySelector')!==m[3].startsWith('#'))continue
      const key=m[3].replace(/^#/,'')
      if(ids.has(key))continue
      const after=m.index+m[0].length
      const prefix=code.slice(Math.max(0,m.index-160),m.index)
      if(!/^\s*\.\s*value\b(?!\s*=(?!=))/.test(code.slice(after,after+100))||
        /(?:\?|&&|\|\||\bif\s*\([^;]*\)|\btry\s*\{)[^;\n]*$/.test(prefix))uncertain.add(key)
      else if(!reads.has(key))reads.set(key,{script:path,position:offset+m.index})
    }
  }
  const findings:MissingInputBinding[]=[]
  for(const [id,{script,position}] of reads){
    if(uncertain.has(id)||dynamic&&!planned.has('#'+id))continue
    const line=files[script].slice(0,position).split(/\r\n?|\n/).length
    findings.push({script,markup,selector:'#'+id,line,
      evidence:'Direct .value read requires #'+id+(dynamic?
        ', not found in static markup. Check whether it is created dynamically.':
        ' but the linked page has no such ID.')+
        (inputs.length?' Input IDs include '+inputs.join(', ')+'.':'')})
    if(findings.length===maxWarnings)break
  }
  return findings
}

export function projectAudit(files:Files,complete=true):string[]{
  const warnings:string[]=[]
  for(const path of Object.keys(files).sort()){
    if(warnings.length===maxWarnings)break
    if(illustrative.test(path))continue
    const warn=(message:string)=>{
      if(warnings.length<maxWarnings)warnings.push(label(path)+' — '+message)
    }
    if(/\.py$/i.test(path)){
      pythonAudit(files[path],warn)
      continue
    }
    if(!/\.[cm]?[jt]s$/i.test(path)||/\.d\.[cm]?ts$/i.test(path))continue
    const refs:string[]=[]
    let pending=false
    // Mask string content and comments first. Only static relative literals
    // receive an index. No raw comment or error message enters the feedback.
    const code=files[path].replace(literals,raw=>{
      if(raw.startsWith('/')){
        if(declaresGap(raw.slice(2,raw.startsWith('/*')?-2:undefined)))pending=true
        return ' '
      }
      if(raw.length<2||raw[0]!==raw.at(-1))return '""'
      const text=raw.slice(1,-1)
      if(text==='click')return '"click"'
      if(unfinished.test(text.trim()))return '"unimplemented"'
      if(complete&&raw[0]!=='`'&&text.length<=512&&/^\.\.?\/[\p{L}\p{N}\p{M} ._@+\/-]+$/u.test(text))
        return '"'+(refs.push(text)-1)+'"'
      return '""'
    })
    if(pending)warn('Comment marks unfinished implementation')
    if(/\bthrow\s+(?:(?:new\s+)?Error\s*\(\s*)?"unimplemented"/.test(code))
      warn('Explicit unimplemented error')
    if(emptyClick.test(code))warn('Empty click handler')
    if(!complete)continue
    const seen=new Set<string>()
    for(const match of code.matchAll(/\b(?:import|from)\s*"(\d+)"/g)){
      const ref=refs[Number(match[1])]
      if(!ref||seen.has(ref))continue
      seen.add(ref)
      if(!localSource(files,path,ref))warn('No local source found for '+label(ref))
      if(warnings.length===maxWarnings)break
    }
  }
  return warnings
}
