import type {Files} from './kinds'
import type {FilePlan} from './projectAssembly'
import {disconnectedInference} from './projectLinks'
import {unlinkedBrowserAssets} from './browserLinks'
import {missingInputBindings} from './projectAudit'
import {safeText} from './projectFiles'
import {browserRequests,handlerSites,type RequestSite,type Route} from './projectHttp'

// Advisory only. An absent token is evidence for inspection, not proof
// that an import fails. Never load a module or execute any project code.
type Finding={path:string,related?:string,reason:string}
const limit=65536

function localImports(files:Files,path:string,source:string){
  const findings:Finding[]=[]
  const imports=/^from[ \t]+(\.?[a-zA-Z_]\w*(?:\.\w+)*)[ \t]+import[ \t]+(?:\(([^)]{1,800})\)|([^\n#;]{1,800}))/gm
  const directory=path.slice(0,path.lastIndexOf('/')+1)
  for(const match of source.matchAll(imports)){
    if(findings.length===5)break
    const module=match[1]
    const base=module.startsWith('.')?directory+module.slice(1).replaceAll('.','/'):module.replaceAll('.','/')
    const provider=base+'.py'
    if(path===provider||!Object.hasOwn(files,provider)||Object.hasOwn(files,base+'/__init__.py'))continue
    if(directory&&!module.startsWith('.')&&Object.hasOwn(files,directory+provider))continue
    const target=files[provider]
    if(target.length>limit||/\b(?:__getattr__|globals|exec|setattr)\b|import\s+\*/.test(target))continue
    const tokens=new Set(target.match(/[a-zA-Z_]\w*/g))
    const wanted=(match[2]??match[3]).split(',').map(s=>s.trim().split(/\s+/)[0])
    const missing=[...new Set(wanted.filter(s=>/^[a-zA-Z_]\w{0,64}$/.test(s)&&!s.startsWith('__')&&!tokens.has(s)))]
    if(!missing.length)continue
    const actual=Array.from(target.matchAll(/^(?:(?:async )?def |class )?([a-zA-Z_]\w{0,60})[ \t]*(?=[:=(])/gm),m=>m[1])
    findings.push({path,related:provider,reason:'Imports absent from '+provider+': '+missing.slice(0,8).join(', ')+
      (actual.length?'. Visible top-level names: '+[...new Set(actual)].slice(0,14).join(', '):'')})
  }
  return findings
}

function compatible(request:string,pattern:string){
  const parts=(s:string)=>s.replace(/\/$/,'').split('/')
  const wanted=parts(request),provided=parts(pattern)
  return wanted.length===provided.length&&provided.every((s,i)=>s===wanted[i]||
    s.includes('<')||s.includes('{')||wanted[i].includes('{}'))
}

function compareRequest(site:RequestSite,routes:Route[]){
  const {method,path,body,reads}=site
  const matching=routes.filter(r=>compatible(path,r.path))
  if(!matching.length){
    // Plain GETs can be asset loads. A request for JSON or a write uses a
    // server interface, so point to concrete alternatives for inspection.
    if(method==='GET'&&(!site.json||/\.\w+$/.test(path)))return
    const choices=routes.filter(r=>r.method===method)
    return 'No matching local route. Visible handlers include '+(choices.length?choices:routes)
      .slice(0,4).map(r=>r.method+' '+r.path).join(', ')+'.'
  }
  const actual=matching.filter(r=>r.method===method)
  if(!actual.length)return 'Handler accepts '+[...new Set(matching.map(r=>r.method))].join(', ')+'. Check the request method.'
  if(actual.length!==1)return
  const {handler,required,returns}=actual[0],issues:string[]=[]
  const names=(keys:string[])=>keys.slice(0,8).join(', ')||'an empty object'
  if(body){
    const missing=required.filter(k=>!body.includes(k))
    if(missing.length)issues.push('Request sends '+names(body)+' but '+handler+' reads '+names(missing)+'.')
  }
  if(reads&&returns){
    const unknown=reads.filter(k=>!returns.includes(k))
    if(unknown.length)issues.push('Page reads '+names(unknown)+' but '+handler+' returns '+names(returns)+'.')
  }
  return issues.join(' ')
}

function httpFindings(files:Files,command:string[]):Finding[]{
  const module=command[1]==='-m'&&command[2]==='uvicorn'?/^([\w.]+):\w+$/.exec(command[3])?.[1]:undefined
  const entry=module?module.replaceAll('.','/')+'.py':command[1]?.replace(/^\.\//,'')
  if(!entry?.endsWith('.py')||!Object.hasOwn(files,entry))return []
  const {routes,collisions,complete}=handlerSites(files[entry])
  const out:Finding[]=Array.from(collisions,reason=>({path:entry,reason}))
  if(!complete||!routes.length)return out
  if(Object.entries(files).some(([path,text])=>path!==entry&&path.endsWith('.py')&&
    /^@\w+\.(?:route|api_route|get|post|put|delete|patch)\s*\(/m.test(text)))return out
  const pages=Object.keys(files).filter(p=>/\.html?$/i.test(p))
  for(const [path,source] of Object.entries(files)){
    if(/(?:^|\/)(?:tests?|fixtures?|examples?|specs?)(?:\/|[._-])|[._-](?:test|spec)\./i.test(path))continue
    if(/\.[cm]?[jt]sx?$/i.test(path)&&pages.length&&!pages.some(p=>files[p].includes(path.split('/').at(-1)!)))continue
    const seen=new Set<string>()
    for(const site of browserRequests(path,source)){
      const issue=compareRequest(site,routes)
      if(!issue)continue
      const reason=site.method+' '+site.path+' — '+issue+' Compare with '+entry+'.'
      if(!seen.has(reason)&&safeText(reason))out.push({path,related:entry,reason})
      seen.add(reason)
      if(out.length>=6)return out
    }
  }
  return out
}

export function integrationFindings(files:Files,plan:FilePlan){
  const out:Finding[]=plan.execution?.kind==='server'?httpFindings(files,plan.execution.command):[]
  const gap=disconnectedInference(files,plan)
  if(gap)out.unshift(gap)
  const steps=plan.execution?.steps??[]
  const planned=steps.filter(s=>s.action==='fill').map(s=>s.target)
  const controls=steps.filter(s=>['fill','select','press','click'].includes(s.action)).map(s=>s.target)
  const pages=Object.keys(files).filter(p=>/\.html?$/i.test(p))
  for(const [path,text] of Object.entries(files)){
    if(out.length>=12)break
    if(text.length>limit)continue
    if(path.endsWith('.py'))out.push(...localImports(files,path,text))
    if(plan.execution?.usesModel&&/\.(py|[cm]?js|ts)$/i.test(path)&&
       /https?:\/\/(?:127\.0\.0\.1|localhost):11434\b/i.test(text)&&
       !/(?:getenv\(|environ(?:\.get\(|\[)|process\.env(?:\.|\[))\s*['"]?OLLAMA_HOST\b/.test(text)){
      out.push({path,reason:'Fixed inference address. Read OLLAMA_HOST at runtime and retain its complete path. Use a fixed local address only as the standalone fallback.'})
    }
    if(!/\.html?$/i.test(path))continue
    const html=text.replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    if(/<(?:script|link)\b[^>]{0,500}?\b(?:src|href)\s*=\s*["'](?:https?:)?\/\/|@import\s+(?:url\()?\s*["']?https?:\/\//i.test(html)){
      const assets=Object.keys(files).filter(p=>/\.(?:css|m?js)$/i.test(p)).slice(0,12)
      out.push({path,reason:'External assets are unavailable. Remove remote references. Only reference actual local files: '+
        (assets.join(', ')||'none')+'. Do not invent replacements or keep classes that require an unavailable library.'})
    }
    if(pages.length===1&&!/<(?:script|template)\b[^>]*>\s*[^<\s]/i.test(html)){
      const ids=new Set(Array.from(html.matchAll(/\sid\s*=\s*["']([\w-]+)["']/gi),m=>'#'+m[1]))
      const absent=[...new Set(controls.filter(s=>/^#[a-zA-Z_][\w-]*$/.test(s)&&!ids.has(s)))]
      if(absent.length)out.push({path,reason:'Planned control IDs not found in static markup: '+absent.slice(0,5).join(', ')+'. Check the live controls and their actual behavior.'})
    }
  }
  if(plan.connections?.length&&plan.execution?.kind==='static'){
    const expected=[...new Set(plan.connections.map(link=>link.provider))]
    for(const gap of unlinkedBrowserAssets(files,expected,'static')){
      const consumer=plan.connections.find(c=>c.provider===gap.asset&&
        (c.caller===gap.entry||gap.roots.includes(c.caller)))?.caller
      if(out.length<12)out.push({path:consumer??gap.entry,related:gap.asset,reason:gap.evidence})
    }
  }
  for(const entry of missingInputBindings(files,planned)){
    if(out.length>=12)break
    out.push({path:entry.script,related:entry.markup,reason:entry.evidence})
  }
  return out.slice(0,12)
}

export function integrationFeedback(files:Files,path:string,plan:FilePlan){
  const hints=integrationFindings(files,plan).filter(f=>f.path===path||f.related===path)
  if(!hints.length)return ''
  const excerpt=hints.map(f=>f.path+' — '+f.reason).join('\n').slice(0,750)
  return safeText(excerpt)?'Possible integration issues, verify against source:\n'+excerpt:''
}

