import {isTest} from './changeSet'
import {bytes,safeText,validPath} from './projectFiles'
import {PlanProblem} from './executionPlan'
import type {FilePlan} from './projectAssembly'
import type {Files} from './kinds'

// The same definition is shown to the caller and the provider. Connections
// guide planning and retrieval only. Executed checks decide if the API works.
export type Connection={caller:string,provider:string,contract:string}

export function readConnections(raw:unknown,paths:string[],existing:Files={}):Connection[]{
  if(!Array.isArray(raw)||raw.length>32)
    throw new PlanProblem('List a short connection for each shared module boundary.')
  const proposed=new Set(paths)
  const known=(name:string)=>typeof name==='string'&&validPath(name)&&(proposed.has(name)||Object.hasOwn(existing,name))
  const edges:Connection[]=[]
  for(const row of raw){
    if(!row||!known(row.caller)||!known(row.provider)||row.caller===row.provider||
        !(proposed.has(row.caller)||proposed.has(row.provider)))
      throw new PlanProblem('Each connection joins two distinct local file paths. Use exact planned or existing paths. Omit external libraries.')
    if(typeof row.contract!=='string'||!row.contract.trim()||!safeText(row.contract)||bytes(row.contract)>650)
      throw new PlanProblem('Each contract must briefly specify exact calls, arguments and return shape.')
    edges.push({caller:row.caller,provider:row.provider,contract:row.contract})
  }
  const executable=paths.filter(p=>!isTest(p)&&/\.(?:[cm]?[jt]sx?|py)$/i.test(p))
  if(executable.length>1&&!edges.some(edge=>executable.includes(edge.caller)||executable.includes(edge.provider)))
    throw new PlanProblem('Name the actual communication between the code modules in connections. Identify both paths and exact signatures.')
  if(bytes(JSON.stringify(edges))>7500)throw new PlanProblem('Shorten the contract descriptions while retaining exact signatures.')
  return edges
}

export function connectionsFor(plan:FilePlan,path:string,limit=1540){
  const rows:string[]=[]
  for(const link of plan.connections??[]){
    if(link.caller!==path&&link.provider!==path)continue
    const line=link.caller+' → '+link.provider+' · '+link.contract
    const n=bytes(line)+1
    if(n>limit)continue
    rows.push(line)
    limit-=n
  }
  return rows.length?'\nShared interfaces (caller → provider)\n'+rows.join('\n'):''
}

// Preserve the planner's order inside cycles. No source is executed or
// inferred by the sorter. The writer resolves completed counterparts from
// their actual declarations rather than relying solely on prose.
export function assemblyOrder(plan:FilePlan){
  const remaining=new Map(plan.files.map(f=>[f.path,f]))
  const dependencies=new Map<string,Set<string>>()
  for(const {caller,provider} of plan.connections??[]){
    if(!remaining.has(caller)||!remaining.has(provider)||provider==='requirements.txt'||isTest(provider))continue
    // Local CSS and scripts bind to markup. The browser loads assets from
    // the document, but authors of those assets need the DOM contract first.
    const page=/\.html?$/i.test(caller)&&/\.(?:css|[cm]?[jt]s)$/i.test(provider)
    const dependent=page?provider:caller
    const deps=dependencies.get(dependent)??new Set<string>()
    deps.add(page?caller:provider)
    dependencies.set(dependent,deps)
  }
  const order:FilePlan['files']=[]
  const packages=remaining.get('requirements.txt')
  remaining.delete('requirements.txt')
  while(remaining.size){
    const entries=[...remaining.values()]
    const ready=entries.filter(f=>![...dependencies.get(f.path)??[]].some(name=>remaining.has(name)))
    const item=ready[0]??entries[0]
    remaining.delete(item.path)
    order.push(item)
  }
  if(packages)order.push(packages)
  return order
}

// Trace local imports from a script entry. Only report a disconnected
// inference provider when every visible model call lives outside that
// closure. Runtime tracing remains the only evidence that a call ran.
export function disconnectedInference(files:Files,plan:FilePlan){
  const run=plan.execution
  if(!run?.usesModel||run.kind!=='server'||!/^python(?:3(?:\.\d+)?)?$/.test(run.command[0]))return
  const entry=run.command[1]?.replace(/^\.\//,'')
  if(!entry?.endsWith('.py')||!Object.hasOwn(files,entry))return
  const paths=Object.keys(files).filter(p=>p.endsWith('.py')&&!isTest(p))
  if(paths.length<2||paths.length>128||paths.some(p=>files[p].length>64000))return
  const providers=paths.filter(p=>/\bOLLAMA_HOST\b|\/api\/(?:chat|generate)\b[\s\S]{0,128}(?:json=|stream=)|\/v1\/chat\/completions\b/.test(files[p]))
  if(!providers.length)return
  const modules=new Map<string,string>()
  for(const p of paths){
    const module=p.slice(0,-3).replace(/\/__init__$/,'').replaceAll('/','.')
    if(modules.has(module))return
    modules.set(module,p)
  }
  const reached=new Set<string>(),queue=[entry]
  for(const path of queue){
    if(reached.has(path))continue
    reached.add(path)
    if(providers.includes(path))return
    const text=files[path]
    if(/\b(?:importlib|__import__|runpy|run_path|exec|eval|sys\.path|pkgutil)\b|\bfrom\s+\.|\\\r?\n/.test(text))return
    // Consider all mentions of a local module as possible links. This
    // overapproximates reachability to avoid declaring a dynamic import absent.
    const tokens=new Set(text.match(/[a-zA-Z_]\w*/g))
    for(const [name,source] of modules){
      if(tokens.has(name.split('.').at(-1)!)&&!reached.has(source))queue.push(source)
    }
  }
  const disconnected=plan.connections?.find(link=>reached.has(link.caller)&&
    modules.has(link.provider.slice(0,-3).replaceAll('/','.'))&&!reached.has(link.provider))
  const path=disconnected?.caller??entry
  const related=disconnected?.provider??providers[0]
  return {path,related,reason:'No visible Python import route from '+entry+' to the local inference implementation in '+
    providers.slice(0,3).join(', ')+'. Connect the actual request handler to the implementation and return its result. '+
    (disconnected?disconnected.contract:'A static success message cannot establish execution.')}
}
