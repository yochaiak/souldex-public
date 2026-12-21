import type {Files} from './kinds'
import {bytes} from './projectFiles'

type Dependency={name:string,specifier:string}
const normalize=(name:string)=>name.toLowerCase().replace(/[-_.]+/g,'-')
const error=()=>Error('project_dependencies_invalid')
const declarations=(source:string)=>source.split(/\r?\n/).map(line=>line.split('#',1)[0].trim()).filter(Boolean)
const rule=/^(?:==|>=|<=|!=|~=|>|<)\s*[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}$/

// Keep the package identity even when its version is malformed. This is
// used to reject "repairs" that merely omit a declared requirement.
export function dependencyNames(source:string):string[]{
  const names=new Set<string>()
  for(const line of declarations(source)){
    const token=/^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(line)?.[0]
    if(token)names.add(normalize(token))
  }
  return [...names]
}

// This checks the syntax supported by the local wheel installer. Only
// the native worker can authorize package names and actual installation.
export function parseRequirements(source:string):Dependency[]{
  if(bytes(source)>16384)throw error()
  return declarations(source).map(line=>{
    const part=/^([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})\s*(.*)$/.exec(line)
    if(!part)throw error()
    const ranges=part[2]?part[2].split(',').map(v=>v.trim()):[]
    if(ranges.length>4||ranges.some(v=>!rule.test(v)))throw error()
    return {name:normalize(part[1]),specifier:ranges.join(',').replace(/\s+/g,'')}
  })
}

const distributions=new Map([['bs4','beautifulsoup4'],['PIL','pillow'],['yaml','pyyaml'],
  ['dotenv','python-dotenv'],['multipart','python-multipart']])

// Resolve direct roots only. Unknown modules remain visible to the model.
// A local module of the same name is never evidence for an installation.
export function dependencyContext(files:Files,available:readonly string[],command:string[],goal:string){
  const modules=new Set<string>()
  const sources=Object.entries(files).filter(([name])=>name.endsWith('.py'))
  const local=new Set(sources.map(([name])=>name.split('/')[0].replace(/\.py$/,'')))
  const add=(name:string)=>{if(name&&!local.has(name)&&modules.size<128)modules.add(name)}
  if(command[1]==='-m')add(command[2]?.split('.')[0])
  for(const [,body] of sources){
    for(const m of body.matchAll(/^[ \t]*(?:from[ \t]+([A-Za-z_]\w*)(?:\.[\w.]+)?[ \t]+import\b|import[ \t]+([^\n;#]{1,600}))/gm)){
      if(m[1])add(m[1])
      else for(const item of m[2].split(','))add(/^\s*(\w+)/.exec(item)?.[1]??'')
    }
  }
  const roots=new Set([...modules].map(m=>distributions.get(m)??normalize(m)))
  const named=new Set((goal.toLowerCase().match(/[a-z0-9]+(?:[._-][a-z0-9]+)*/g)??[]).map(normalize))
  const choices=available.map(normalize).filter(name=>roots.has(name)||named.has(name))
  return {modules:[...modules],choices,required:choices.filter(name=>roots.has(name))}
}

export function renderRequirements(raw:string,context:ReturnType<typeof dependencyContext>){
  const rows=JSON.parse(raw)?.packages
  if(!Array.isArray(rows)||rows.length>32)throw error()
  const result=new Map<string,string>()
  for(const entry of rows){
    if(typeof entry?.name!=='string'||typeof entry.specifier!=='string'||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.name)||
      !/^[<>=!~0-9., \t]*$/.test(entry.specifier))throw error()
    const name=normalize(entry.name)
    const [row]=parseRequirements(name+entry.specifier)
    if(!row||row.name!==name||!context.choices.includes(name)||result.has(name))throw error()
    result.set(name,row.name+row.specifier)
  }
  if(context.required.some(name=>!result.has(name)))throw error()
  return result.size?[...result.values()].join('\n')+'\n':''
}


export type ImportEvidence={provider:string,missing:string}

export function readImportEvidence(raw:unknown):ImportEvidence|undefined{
  if(!raw||typeof raw!=='object'||Object.keys(raw).length!==2||!('provider' in raw)||!('missing' in raw))return
  const {provider,missing}=raw
  const valid=(s:unknown):s is string=>typeof s==='string'&&s.length<=64&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s)
  if(valid(provider)&&valid(missing)&&provider!==missing)return {provider,missing}
}

// A direct dependency can declare a feature whose import requires an
// optional wheel. The proposed change must leave every existing byte in
// place. An explicitly requested version or any other edit needs a
// different path through the normal dependency review.
export function assertImportAppend(before:string,after:string,missing:string){
  const newline=before.includes('\r\n')?'\r\n':'\n'
  const appended=before+(before.endsWith('\n')?'':newline)+missing
  if(after!==appended&&after!==appended+newline)throw Error('Preserve the manifest and append only the missing package name.')
}
