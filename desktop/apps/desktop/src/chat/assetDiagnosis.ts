import {parse,type DefaultTreeAdapterTypes} from 'parse5'
import {isTest} from './changeSet'
import {routingDiagnostic} from './executionSoul'
import type {ExecutionPlan} from './executionPlan'
import type {Files} from './kinds'
import {pythonRouteSource} from './projectHttp'

// A failed request names a URL. The module that serves it, the file
// on disk and the page that references it can all be different.
function missingResources(raw:string){
  if(!raw.startsWith('GET /')||!raw.includes('\nVisible controls '))return
  const [issue,log]=raw.split(/\r?\nVisible controls /,1)[0].split('\nServer output\n')
  // Require a browser observation. Access logs can confirm a request
  // but cannot supply a new one. Keep unfamiliar exceptions in charge.
  const paths=new Set<string>()
  for(const line of issue.split(/\r?\n/)){
    const match=/^GET \/((?:[\w-]+\/)*[\w][\w.-]*\.(?:m?js|css)) returned 404$/.exec(line)
    if(match){paths.add(match[1]);continue}
    if(line==='The requested interaction did not reach its expected visible result.'||
       line==='Failed to load resource: the server responded with a status of 404 (Not Found)'||
       /^Refused to (?:execute script|apply style) from '\/[^']+' because its MIME type /.test(line))continue
    return
  }
  if(raw.split('\nServer output\n').length>2)return
  if(log&&routingDiagnostic(log).split(/\r?\n/).some(line=>line&&line!=='[redacted]'&&
      !paths.has(/^GET \/(\S+) returned 404$/.exec(line)?.[1]??'')))return
  if(paths.size&&paths.size<=6)return paths
}

function linked(html:string,missing:Set<string>){
  if(html.length>128*1024||/\{\{|\{%|<%|<\?/.test(html))return false
  const pending=new Set(missing)
  const nodes:DefaultTreeAdapterTypes.Node[]=[parse(html)]
  for(const node of nodes){
    if('childNodes' in node)for(const child of node.childNodes)nodes.push(child)
    if(!('tagName' in node))continue
    if(['base','template','noscript','iframe'].includes(node.tagName))return false
    const attr=(name:string)=>node.attrs.find(a=>a.name===name)?.value
    const script=node.tagName==='script'
    const type=attr('type')?.trim().toLowerCase()??''
    if(script&&!['','module','text/javascript','application/javascript'].includes(type))continue
    if(!script&&(node.tagName!=='link'||attr('rel')?.toLowerCase()!=='stylesheet'))continue
    const link=attr(script?'src':'href')?.split(/[?#]/,1)[0].replace(/^\.?\//,'')
    if(link&&(script?/\.m?js$/:/\.css$/).test(link))pending.delete(link)
  }
  return !pending.size
}

// One literal directory mapped onto one public prefix. This is advisory
// source evidence only. Never fetch a guessed URL, change a link directly
// or count the mapping as a successful browser check.
function servedPrefix(source:string,page:string,paths:Set<string>,assets:Map<string,string>){
  if(!/^from (?:starlette|fastapi)\.staticfiles import StaticFiles\s*$/m.test(source)||
     (source.match(/\.mount\s*\(/g)??[]).length!==1)return
  const mount=/^(\w+)\.mount\(\s*["'](\/(?:[\w-]+\/)*[\w-]*)["']\s*,\s*StaticFiles\(\s*directory\s*=\s*["']([\w-]+(?:\/[\w-]+)*)["']\s*(?:,\s*html\s*=\s*(True|False)\s*)?\)\s*(?:,\s*name\s*=\s*["'][\w-]+["']\s*)?\)\s*$/m.exec(source)
  if(!mount)return
  const [,owner,base,folder,index]=mount
  const prefix=base.endsWith('/')?base:base+'/'
  const indexPage=prefix==='/'&&index==='True'&&page===folder+'/index.html'
  const rootRoute=source.includes('@'+owner+'.get(')||/\bRoute\(\s*["']\/["']\s*,/.test(source)
  if(!indexPage&&!(rootRoute&&source.includes(page)))return
  const links=[]
  for(const path of paths){
    const file=assets.get(path)!
    if(!file.startsWith(folder+'/'))return
    const relative=file.slice(folder.length+1)
    // Only literal segment composition, never a guessed basename.
    // Disk path, omitted prefix, or public prefix plus disk path.
    if(path!==file&&path!==relative&&'/'+path!==prefix+file)return
    const url=prefix+relative
    if(url==='/'+path||source.includes('"'+url+'"')||source.includes("'"+url+"'"))return
    links.push('/'+path+' → '+url)
  }
  const evidence='The linked files exist. The server maps '+folder+
    '/ to '+prefix+'. Compare requested and declared URLs: '+links.join(', ')+'. Preserve any query strings.'
  if(evidence.length<=510)return evidence
}

export function assetDiagnosis(files:Files,raw:string,execution?:ExecutionPlan){
  if(execution?.kind!=='server'||!/^python(?:3(?:\.\d+)?)?$/.test(execution.command[0]))return
  const missing=missingResources(raw)
  if(!missing)return
  const paths=Object.keys(files).filter(p=>!isTest(p))
  const pages=paths.filter(p=>/\.html?$/i.test(p))
  const page=pages[0],entry=execution.command[1]
  if(pages.length!==1||!paths.includes(entry)||!entry.endsWith('.py'))return
  const assets=new Map<string,string>()
  for(const path of missing){
    const name=path.split('/').at(-1)!
    const matches=paths.filter(p=>p.split('/').at(-1)===name)
    if(matches.length!==1)return
    assets.set(path,matches[0])
  }
  if(!linked(files[page],missing))return
  // Follow the entry's direct imports once. Do not infer dynamic imports,
  // package aliases or an unrelated module that happens to define a mount.
  const root=pythonRouteSource(files[entry])
  if(!root)return
  const modules=[entry]
  for(const match of root.matchAll(/^from ([a-zA-Z_]\w*(?:\.\w+)*) import \w+\s*$/gm)){
    const path=match[1].replaceAll('.','/')+'.py'
    if(paths.includes(path)&&!modules.includes(path))modules.push(path)
    if(modules.length>16)return
  }
  const owners=modules.filter(p=>files[p].includes('.mount'))
  if(owners.length===1){
    const source=pythonRouteSource(files[owners[0]])
    const note=servedPrefix(source,page,missing,assets)
    if(note)return {path:page,note}
    return
  }
  // With no declared static route, keep a unique HTTP serving module
  // ahead of its assets. Do not guess when competing handlers exist.
  const handlers=paths.filter(p=>/\.(?:py|[cm]?js)$/.test(p)&&
    /@\w+\.(?:route|get|post|delete|put)|def do_[A-Z]+|createServer\(|\.listen\(/.test(files[p]))
  if(handlers.length!==1||handlers[0]!==entry||!root.includes(page)||
     !/^[ \t]*(?:def do_GET\(|@\w+\.(?:route|get)\(\s*["']\/["'])/m.test(root)||
     /\b(?:mount|static_url_path|static_folder|send_from_directory|StaticFiles|SimpleHTTPRequestHandler)\b|<path:|\{[^}]{1,64}:path\}/.test(root))return
  for(const path of missing)if(assets.get(path)!==path||root.includes(path.split('/').at(-1)!))return
  return {path:entry,note:'The files requested by '+page+' exist at their linked paths. Check how the server exposes them.'}
}
