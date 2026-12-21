import type {Files} from './kinds'
import {httpContext} from './projectHttp'

// Source excerpts only. Never import the project, execute a module or fetch
// a resource. Checks against a running application remain authoritative.
const bytes=new TextEncoder()
const clip=(text:string,n:number)=>text.slice(0,n).replace(/[\ud800-\udbff]$/,'')
const script=/\.[cm]?[jt]sx?$/i
const markup=/\.html?$/i
const basename=(path:string)=>path.split('/').at(-1)!
const stem=(path:string)=>basename(path).replace(/\.[^.]+$/,'')
const directory=(path:string)=>path.slice(0,path.lastIndexOf('/')+1)

function elements(text:string){
  const ids=new Set<string>(),controls=new Set<string>()
  // Match an entire attribute before looking for its name. A data-id or a
  // string inside a script is not an element ID.
  let skip=''
  const tags=/<!--[\s\S]*?(?:-->|$)|<(\/?[a-z][\w:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi
  for(const match of text.matchAll(tags)){
    const tag=match[1]?.toLowerCase()
    if(!tag)continue
    if(skip){if(tag==='/'+skip)skip='';continue}
    if(tag==='script'||tag==='style')skip=tag
    if(!match[2])continue
    for(const a of match[2].matchAll(/\s([^=\s]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)){
      const key=a[1].toLowerCase(),value=a[2]??a[3]??a[4]
      if(!value||value.length>100||/\s/.test(value))continue
      if(key==='id')ids.add(value)
      if(key==='name'&&/^(input|textarea|select|button)$/.test(tag))controls.add(key+'='+value)
      if(tag==='form'&&(key==='action'||key==='method')||tag==='script'&&key==='src')
        controls.add(tag+' '+key+'='+value)
    }
    if(ids.size>=80)break
  }
  const bindings=new Set<string>()
  for(const m of text.matchAll(/\{(?:\{|%)\s*(?:for\s+[\w, ]+\s+in\s+)?([\w]+(?:\.[\w]+){0,4})/g)){
    if(bindings.size>=14)break
    bindings.add(m[1])
  }
  return [ids.size?'Element IDs '+[...ids].join(' '):'',[...controls].join(' '),bindings.size?'Template references '+[...bindings].join(' '):''].filter(Boolean)
}

function jsonKeys(text:string){
  const keys:string[]=[]
  function visit(value:unknown,parent:string,depth:number){
    if(depth>3||!value||typeof value!=='object')return
    if(Array.isArray(value))return visit(value[0],parent+'[]',depth+1)
    for(const [key,item] of Object.entries(value)){
      if(keys.length>=48)break
      const name=(parent?parent+'.':'')+clip(key,64)
      keys.push(name)
      visit(item,name,depth+1)
    }
  }
  try{visit(JSON.parse(text),'',0)}catch{return []}
  return keys.length?['Keys '+keys.join(' ')]:[]
}

// On repairs, declarations used by the target take precedence over the
// first declarations in a provider. Keep original names through aliases.
function imports(source:string){
  const used=new Map<string,Set<string>>()
  function add(module:string,list:string){
    const key=module.includes('/')?stem(module):module.split('.').at(-1)!
    const names=used.get(key)??new Set<string>()
    for(const part of list.split(',')){
      const symbol=/^\s*(?:type\s+)?([\w$]+)/.exec(part)?.[1]
      if(symbol)names.add(symbol)
    }
    if(names.size)used.set(key,names)
  }
  for(const m of source.matchAll(/\bimport\s*\{([^}]{1,800})\}\s*from\s*['"](\.[^'"]{1,200})['"]/g))
    add(m[2],m[1])
  for(const m of source.matchAll(/^\s*from[ \t]+([\w.]+)[ \t]+import[ \t]+(?:\(([^)]{1,800})\)|([^\n#;]{1,800}))/gm))
    add(m[1],m[2]??m[3])
  return used
}

function symbols(path:string,text:string,names?:Set<string>){
  const http=httpContext(path,text)
  if(markup.test(path))return [...elements(text),http].filter(Boolean)
  if(/\.json$/i.test(path))return jsonKeys(text)
  if(/\.(?:txt|md)$/i.test(path))return [clip(text,240)]
  const routes=new Set<string>(),api=new Set<string>(),fields=new Set<string>(),selected=new Set<string>()
  const python=/\.py$/i.test(path),sql=/\.sql$/i.test(path)
  const lines=text.split('\n')
  let owner='',verb=''
  for(const [index,raw] of lines.entries()){
    let line=raw.trim().slice(0,320)
    if(!line||/^(?:#|\/\/|\/\*|\*|--)/.test(line))continue
    // Include module-level values without exposing literals. A consumer
    // needs to know which identifiers it can import from the provider.
    if(python){
      const binding=/^([a-zA-Z_]\w{0,79})(?:\s*:\s*[^=]{1,100})?\s*=(?!=)/.exec(raw)?.[1]
      if(binding){
        const label='module value '+binding
        if(names?.has(binding))selected.add(label)
        else if(api.size<24)api.add(label)
      }
    }
    if(!names&&routes.size>=20&&api.size>=24&&fields.size>=32)break
    if(/^(?:export )?(?:async )?(?:function |def |@)|\bfetch\(/.test(line)&&line.includes('(')&&!line.includes(')')){
      for(let n=index+1;n<Math.min(index+7,lines.length)&&line.length<280&&!line.includes(')');n++)
        line+=' '+lines[n].trim().slice(0,160)
    }
    if(routes.size<20){
      if(/^(?:async )?def /.test(line))verb=/^def do_([A-Z]+)\(/.exec(line)?.[1]??''
      const route=/\b\w+\.(get|post|put|delete|patch|options|head|websocket|route)\(\s*["'](\/[^"']{0,120})["']/i.exec(line)
      const branch=/\b(?:path|url)(?:\.pathname)?\s*===?\s*["'](\/[^"']{0,120})["']/.exec(line)
      const call=/\bfetch\(\s*["'`](\/[^"'`]{0,120})["'`]/.exec(line)
      if(route&&!(python&&http))routes.add(route[1].toLowerCase()==='route'?clip(line,150):route[1].toUpperCase()+' '+route[2])
      if(branch)routes.add([verb||/\bmethod\s*===?\s*['"]([A-Z]+)['"]/.exec(line)?.[1],branch[1]].filter(Boolean).join(' '))
      if(call&&!http)routes.add(['fetch',/\bmethod\s*:\s*['"]([A-Za-z]+)['"]/.exec(line)?.[1],call[1].split(/[?#]/,1)[0]].filter(Boolean).join(' '))
    }
    if(python&&fields.size<32&&/\w+\.(?:append|extend)\(|\brender_template\(|\bjsonify\(|\brequest\.(?:form|json|args)\b|\breturn\s+\{/.test(line)){
      fields.add(clip(line,160))
    }
    const container=/^(?:export (?:default )?)?(?:class|interface|type|struct|enum)\s+([\w$]+)/.exec(line)
    if(container)owner=container[1]
    else if(python?/^\S/.test(raw):/^}/.test(raw))owner=''
    if(sql){
      const table=/^CREATE TABLE (?:IF NOT EXISTS )?["`]?([\w]+)/i.exec(line)
      if(table)owner=table[1]
    }
    if((names||api.size<24)&&/^(?:export\b|module\.exports|exports\.|(?:async )?(?:function|def)\s|class\s|interface\s|pub\s|func\s|CREATE\s+TABLE\b)/i.test(line)){
      const declaration=owner&&python?line.replace(/^(?:async )?def /,owner+'.'):line
      const signature=clip(declaration.replace(/\)\s*\{.*$/,')'),155)
      const exposed=/^(?:export )?(?:async )?(?:function|def|class|interface|const|let|var|type)\s+([\w$]+)/.exec(line)?.[1]
      if(names&&(exposed&&names.has(exposed)||names.has(owner)))selected.add(signature)
      else if(api.size<24)api.add(signature)
    }
    if(fields.size>=32)continue
    const member=/^(?:self\.|this\.)([\w$]+)\s*[:=]/.exec(line)
    const field=owner&&/^\s/.test(raw)&&/^(?:public |readonly )*([\w$]+)\??\s*(?::|=\s*(?:mapped_column|Column|Field)\()/.exec(line)
    const method=!python&&owner&&/^(?:(?:public|async|static) )*(?!(?:if|for|while|switch|catch)\()([\w$]+\([^)]{0,110}\))\s*(?:\{|:)/.exec(line)
    const table=sql&&/^["`]?([\w]+)["`]?\s+(?:INT|TEXT|REAL|BOOL|VARCHAR|DATE|FLOAT|CHAR|NUMERIC|DECIMAL|BLOB|UUID|JSON|TIMESTAMP)/i.exec(line)
    const name=member?.[1]||(field&&field[1])||(method&&method[1])||(table&&table[1])
    if(name)fields.add((owner?owner+'.':'')+name)
    for(const ref of line.matchAll(/\b(?:getElementById|querySelector)\(\s*['"]([^'"]{1,90})['"]/g))
      if(fields.size<32)fields.add(ref[1])
    for(const ref of line.matchAll(/\b(data|payload|request|body|response|result)(?:\.get\(\s*|\[|\.)['"]?([\w$-]{1,64})/g))
      if(fields.size<32)fields.add(ref[1]+'.'+ref[2])
  }
  const chosen=selected.size?[...selected]:[...api]
  const members=selected.size?[...fields].filter(f=>names?.has(f.split('.')[0])):[...fields]
  return [http,clip([...routes].join('\n'),400),members.length?'Fields '+clip(members.join(' '),350):'',...chosen].filter(Boolean)
}

function references(text:string,path:string){
  const name=stem(path)
  return text.includes(basename(path))||text.includes('import '+name)||text.includes('from '+name+' ')||
    text.includes('.'+name+' import ')||text.includes('/'+name+'"')||text.includes('/'+name+"'")
}


// When the provider hasn't been written yet, its callers are a stronger
// source of interface requirements than a prose description. Report direct
// uses only. All excerpts stay in the ordinary UTF-8 retrieval budget.
function callerExamples(path:string,source:string,focus:string){
  if(!path.endsWith('.py')||!focus.endsWith('.py'))return []
  const names=new Map<string,string>(),instances=new Map<string,string>()
  const calls=new Set<string>()
  const provider=focus.slice(0,-3)
  for(const m of source.matchAll(/^from[ \t]+(\.?[\w.]+)[ \t]+import[ \t]+(?:\(([^)]{1,800})\)|([^\n;#]{1,800}))/gm)){
    const target=m[1].startsWith('.')?directory(path)+m[1].slice(1).replaceAll('.','/'):m[1].replaceAll('.','/')
    if(target!==provider)continue
    for(const entry of (m[2]??m[3]).split(',')){
      const item=/^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(entry)
      if(item)names.set(item[2]??item[1],item[1])
    }
  }
  if(!names.size)return []
  const lines=source.split('\n')
  for(const line of lines){
    const bound=/^\s*((?:self\.)?\w+)\s*(?::[^=]{1,90})?=\s*(\w+)\s*\(/.exec(line)
    if(bound&&names.has(bound[2]))instances.set(bound[1],names.get(bound[2])!)
  }
  for(const line of lines){
    if(calls.size>=14)break
    if(/^\s*(?:#|class |(?:async )?def )/.test(line))continue
    const visible=line.slice(0,450)
    for(const m of visible.matchAll(/(?<![\w.])((?:self\.)?\w+)(?:\.(\w+))?\s*(?=(\([^#\n]{0,115}))/g)){
      const owner=names.get(m[1])??instances.get(m[1])
      if(!owner||(!m[2]&&!names.has(m[1])))continue
      const suffix=m[3].split(')')[0]
      calls.add(owner+(m[2]?'.'+m[2]:'')+suffix+(m[3].includes(')')?')':'…'))
    }
  }
  return [clip('Imported here: '+[...names.values()].join(', '),175),
    ...(calls.size?[clip('Calls in this file:\n'+[...calls].join('\n'),730)]:[])]
}

export function priorInterfaces(files:Files,focus='',budget=4000):string{
  if(!Number.isSafeInteger(budget)||budget<=0)return ''
  const target=stem(focus),current=Object.hasOwn(files,focus)?files[focus].slice(0,8192):''
  const used=imports(current)
  const client=script.test(focus)||/\.css$/i.test(focus)
  const ranked=Object.keys(files).filter(p=>p!==focus).map((path,i)=>{
    const name=stem(path),prefix=files[path].slice(0,4096)
    const linked=!!focus&&(name===target||references(current,path)||references(prefix,focus))
    const pair=client&&markup.test(path)||markup.test(focus)&&script.test(path)
    const route=/\.\s*(?:get|post|put|patch|delete|route|websocket)\(\s*['"]\/|\bdef do_[A-Z]+\(|\bfetch\(/i.test(prefix)
    const score=Number(used.has(name))*20+Number(linked)*10+Number(pair)*7+Number(route)*5+
      Number(!!focus&&directory(path)===directory(focus))*2+
      Number(/\.(?:[cm]?[jt]sx?|py|html?|rs|go|sql|json)$/i.test(path))
    return {path,score,i}
  }).sort((a,b)=>b.score-a.score||b.i-a.i)
  const lines:string[]=[]
  let left=Math.min(4000,budget)
  for(const {path} of ranked.slice(0,24)){
    if(left<45)break
    const source=files[path].slice(0,65536)
    const parts=[...callerExamples(path,source,focus),...symbols(path,source,used.get(stem(path)))]
    if(!parts.length)continue
    // Charge the escaped JSON and newline, including multi-byte identifiers.
    const room=Math.min(left,1100)-bytes.encode(JSON.stringify({path,excerpt:''})).length-1
    if(room<=0)continue
    const data=parts.join('\n')
    let excerpt=clip(data,room)
    while(excerpt&&bytes.encode(JSON.stringify(excerpt)).length-2>room)
      excerpt=clip(excerpt,Math.floor(excerpt.length*0.9))
    if(!excerpt)continue
    const line=JSON.stringify({path,excerpt})
    left-=bytes.encode(line).length+1
    lines.push(line)
  }
  return lines.join('\n')
}
