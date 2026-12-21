// Bounded, read-only evidence for small local browser/server projects.
// Never execute a source fragment. Omit dynamic shapes rather than guessing.
type Token={word:string,parts?:Token[],lineBreak?:boolean}
type Fields=Map<string,Token[]>
export type RequestSite={
  method:string,path:string,body?:string[],reads?:string[],json:boolean
}
export type Route={
  method:string,path:string,handler:string,required:string[],reads:string[],returns?:string[]
}
const member=/^[A-Za-z_$][\w$-]{0,70}$/
const tokens=/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|\x60(?:[^\x60\\]|\\[\s\S])*\x60?|[\w$]+|===?|=>|\S/g

// A nested expression occupies a single slot. Commas in argument values
// and apparent calls inside strings therefore do not become fields or sites.
function groups(source:string){
  const root:Token[]=[],all=[root],stack=[{end:'',items:root}]
  let previous=0
  for(const match of source.matchAll(tokens)){
    const word=match[0]
    if(word.startsWith('//')||word.startsWith('/*'))continue
    const lineBreak=source.slice(previous,match.index).includes('\n')
    previous=match.index!+word.length
    const top=stack.at(-1)!
    const end=word==='('?')':word==='['?']':word==='{'?'}':''
    if(end){
      if(stack.length>64)return []
      const parts:Token[]=[]
      top.items.push({word,parts})
      all.push(parts)
      stack.push({end,items:parts})
    }else if(word===top.end)stack.pop()
    else if(')]}'.includes(word))return []
    else top.items.push({word,lineBreak})
  }
  return stack.length===1?all:[]
}

function literal(word?:string){
  if(word&&word.length>=2&&/^[\x60"']/.test(word)&&word[0]===word.at(-1)&&!word.includes('\\'))
    return word.slice(1,-1)
}
function split(items:Token[]){
  const result:Token[][]=[]
  let entry:Token[]=[]
  for(const token of items){
    if(token.word===','){if(entry.length)result.push(entry);entry=[]}
    else entry.push(token)
  }
  if(entry.length)result.push(entry)
  return result
}
function fields(items:Token[],separator=':',shorthand=false):Fields|undefined{
  const out:Fields=new Map()
  for(const pair of split(items)){
    const name=literal(pair[0].word)??pair[0].word
    if(!member.test(name)||out.has(name))return
    if(shorthand&&pair.length===1)out.set(name,pair)
    else if(pair[1]?.word===separator&&pair.length>2)out.set(name,pair.slice(2))
    else return
  }
  return out
}
const words=(items:Token[])=>items.map(t=>t.word).join(' ')
const verbs=new Set(['GET','POST','PUT','PATCH','DELETE'])

// Only resolve literal local constants. A path substitution is
// one unknown segment, never a guessed identifier or a query value.
function localPath(parts:Token[],bases:Map<string,string>){
  if(parts.length>20)return
  let path=''
  for(let i=0;i<parts.length;i+=2){
    if(i&&parts[i-1].word!=='+')return
    const word=parts[i].word
    let part=literal(word)??bases.get(word)
    if(part===undefined&&i&&member.test(word))part='{}'
    if(part===undefined)return
    if(word.startsWith('\x60'))part=part.replace(/\$\{([^{}]{1,128})\}/g,(_,name:string)=>bases.get(name.trim())??'{}')
    path+=part
  }
  path=path.split(/[?#]/,1)[0]
  if(/^\/(?!\/)[\w{}./~-]{0,155}$/.test(path)&&!path.includes('..')&&!path.includes('//'))return path
}

// Limit response evidence to the exact variable assigned from this call in
// the same block. Optional chaining, fallbacks and aliases remain unknown.
function responseReads(block:Token[],i:number){
  const id=block[i-3]?.word
  if(!id||!member.test(id)||block[i-2]?.word!=='='||block[i-1]?.word!=='await')return {}
  const tail=block.slice(i+2,i+100)
  const j=tail.findIndex((t,k)=>t.word===id&&words(tail.slice(k+1,k+4))==='. json (')
  if(j<0||tail.slice(0,j).some((t,k)=>t.word===id&&tail[k+1]?.word==='='))return {}
  const result=tail[j-3]
  if(!result||tail[j-2].word!=='='||tail[j-1].word!=='await')return {json:true}
  if(tail[j+4]&&tail[j+4].word!==';'&&!tail[j+4].lineBreak)return {json:true}
  const reads=new Set<string>()
  for(let k=j+4;k<tail.length;k++){
    if(tail[k].word===result.word&&(tail[k+1]?.word==='='||tail[k+3]?.word==='='))break
    if(tail[k].word!==result.word||tail[k+1]?.word!=='.'||tail[k-1]?.word!=='='||
       !['textContent','innerText','value'].includes(tail[k-2]?.word))continue
    const field=tail[k+2]?.word
    if(field&&member.test(field)&&(!tail[k+3]||tail[k+3].word===';'||
        tail[k+3].lineBreak&&member.test(tail[k+3].word)))reads.add(field)
  }
  return {json:true,reads:[...reads]}
}

function clientScript(source:string):RequestSite[]{
  const blocks=groups(source),sites:RequestSite[]=[]
  const basesAt=new Map<Token[],Map<string,string>>()
  for(const block of blocks){
    const bases=new Map(basesAt.get(block))
    for(const [i,token] of block.entries()){
      if(token.parts){
        const params=block[i-1]?.word==='=>'?block[i-2]:block[i-1]
        const scoped=new Map(bases)
        if(token.word==='{'&&params?.word==='(')for(const p of params.parts!)scoped.delete(p.word)
        basesAt.set(token.parts,scoped)
      }
      const name=block[i+1]?.word
      if(['const','let','var'].includes(token.word)&&name&&member.test(name)){
        bases.delete(name)
        const value=literal(block[i+3]?.word),next=block[i+4]
        if(bases.size<24&&token.word==='const'&&block[i+2]?.word==='='&&value!==undefined&&/^\/(?!\/)[\w./~-]*$/.test(value)&&
          (!next||next.word===';'||next.lineBreak&&member.test(next.word)))bases.set(name,value)
      }
      if(token.word!=='fetch'||block[i+1]?.word!=='('||block[i-1]?.word==='.'&&block[i-2]?.word!=='window')continue
      const args=split(block[i+1].parts!)
      if(!args.length||args.length>2)continue
      const path=localPath(args[0],bases)
      if(!path)continue
      const opts=args[1]
      if(opts&&(opts.length!==1||opts[0].word!=='{'))continue
      const options=fields(opts?.[0].parts??[])
      if(!options)continue
      const verb=options.get('method')
      const method=!verb?'GET':verb.length===1?literal(verb[0].word)?.toUpperCase():undefined
      if(!method||!verbs.has(method))continue
      const value=options.get('body')??[]
      const json=words(value)==='JSON . stringify ('?value[3].parts:undefined
      const body=json?.length===1&&json[0].word==='{'?fields(json[0].parts!,':',true):undefined
      sites.push({path,method,body:body?[...body.keys()]:undefined,json:false,...responseReads(block,i)})
      if(sites.length===32)return sites
    }
  }
  return sites
}

export function browserRequests(path:string,source:string):RequestSite[]{
  if(source.length>65536||!source.includes('fetch'))return []
  if(/\.[cm]?[jt]sx?$/i.test(path))return clientScript(source)
  if(!/\.html?$/i.test(path))return []
  const html=source.replace(/<!--[\s\S]*?(?:-->|$)/g,'')
  return Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi))
    .filter(m=>!/\bsrc\s*=|\btype\s*=\s*["']application\/json/i.test(m[1]))
    .flatMap(m=>clientScript(m[2])).slice(0,32)
}

function handlerFields(body:string){
  const bound=new Set<string>(),reads=new Set<string>(),required=new Set<string>()
  for(const m of body.matchAll(/^[ \t]*(\w+)\s*=\s*(?:await\s+)?request\.(?:json(?:\(\))?|get_json\([^)]{0,100}\))(?=[ \t]*(?:or \{\})?[ \t]*$)/gm))
    bound.add(m[1])
  const guarded=/\b(?:if|try|setdefault|update)\b|\[[^\]\n]{1,80}\]\s*=(?!=)/.test(body)
  for(const m of body.matchAll(/(?<![\w.])(\w+|request\.(?:json|get_json\(\)))\s*(\[|\.get\()\s*["']([\w-]{1,60})["']/g)){
    if(!m[1].startsWith('request.')&&!bound.has(m[1]))continue
    reads.add(m[3])
    if(!guarded&&m[2]==='[')required.add(m[3])
  }
  const result=[...body.matchAll(/^[ \t]*return\s+/gm)]
  let returns:string[]|undefined
  if(result.length===1){
    const tail=body.slice(result[0].index!+result[0][0].length)
    const expression=groups(tail)[0]??[]
    const args=expression.length===2&&expression[0].word==='jsonify'&&expression[1].word==='('?expression[1].parts:undefined
    const object=args??expression
    const dict=object.length===1&&object[0].word==='{'?object[0].parts:undefined
    const keys=dict&&split(dict).every(pair=>literal(pair[0].word))?fields(dict):args?fields(args,'='):undefined
    if(keys)returns=[...keys.keys()]
  }
  return {reads:[...reads],required:[...required],returns}
}

const pythonStrings=/#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:[^"\n\\]|\\.)*"?|'(?:[^'\n\\]|\\.)*'?/g
const decorator=/^@(\w{1,80})\.(route|api_route|get|post|put|delete|patch)\s*\(([^()]{1,600})\)[ \t]*$/gm

export function pythonRouteSource(raw:string){
  if(raw.length>65536)return ''
  return raw.replaceAll('\r','').replace(pythonStrings,s=>
    s.startsWith('#')?'':/^["'][\w.{}:/<>-]{1,160}["']$/.test(s)?s:'""')
}

export function handlerSites(raw:string){
  const routes:Route[]=[],collisions=new Set<string>()
  const empty={routes,collisions,complete:false}
  if(raw.length>65536||!raw.includes('@'))return empty
  // Keep literal paths, names and object keys. Drop comments, docstrings
  // and embedded source so text inside a response cannot declare a route.
  const source=pythonRouteSource(raw)
  const owners=new Set<string>(),endpoints=new Map<string,{path:string,end:number}>()
  let complete=!/\.(?:include_router|register_blueprint|add_api_route|add_url_rule|mount|add_route)\s*\(|\b(?:Blueprint|APIRouter)\s*\(/.test(source)
  let found=0
  for(const m of source.matchAll(decorator)){
    if(routes.length>=32)return empty
    const [annotation,owner,verb,parameters]=m
    const path=/^\s*(?:path\s*=\s*)?["'](\/[\w/.:{}<>-]{0,155})["'](?=\s*(?:,|$))/.exec(parameters)?.[1]
    if(!path)continue
    const methods=/\bmethods\s*=\s*[\[({]([^\])}]+)[\])}]/.exec(parameters)?.[1]
    const names=methods?.split(',').map(s=>s.trim()).filter(Boolean).map(s=>literal(s)?.toUpperCase())
    if(/\bmethods\s*=/.test(parameters)&&(!names?.length||names.some(n=>!n||!verbs.has(n))))continue
    const methodsUsed=names??[verb.endsWith('route')?'GET':verb.toUpperCase()]
    const suffix=source.slice(m.index!+annotation.length)
    const def=/^\s*(?:@[^\n]{1,600}\n)*(?:async +)?def +(\w{1,80})\s*\([^\n]{0,600}\)\s*(?:->[^\n:]+)?:/.exec(suffix)
    if(!def)continue
    const handler=def[1]
    const body=suffix.slice(def[0].length).split(/\n(?=\S)/,1)[0]
    const shape=handlerFields(body)
    if(/\bresponse_model\s*=/.test(parameters))shape.returns=undefined
    for(const method of methodsUsed)if(method)routes.push({method,path,handler,...shape})
    owners.add(owner)
    found++
    const before=source.slice(0,m.index)
    const imported=Array.from(before.matchAll(/^from\s+[\w.]+ +import +([^\n]+)/gm))
      .some(row=>row[1].split(',').some(item=>item.trim().split(/\s+as\s+/).at(-1)===handler))
    if((imported||new RegExp('^(?:async +)?def +'+handler+'\\s*\\(','m').test(before))&&
        new RegExp('(?<![\\w.])'+handler+'\\s*\\(').test(body))
      collisions.add('Handler '+handler+' for '+path+' shadows an earlier binding and calls '+handler+' directly. Give the handler a distinct name and call the intended helper.')
    // Flask derives its endpoint from the function name. FastAPI permits
    // distinct routes with identical function names, so do not infer this.
    if(new RegExp('^'+owner+'\\s*=\\s*(?:flask\\.)?Flask\\s*\\(','m').test(source)&&!/\bendpoint\s*=/.test(parameters)){
      const key=owner+'.'+handler
      const previous=endpoints.get(key),end=m.index!+annotation.length+def[0].length
      if(previous&&previous.end!==end)
        collisions.add('Flask handlers for '+previous.path+' and '+path+' share endpoint '+handler+'. Give distinct view functions unique names.')
      endpoints.set(key,{path,end})
    }
    if(/<(?:path|[^>:]*path):|:[^}]*path}/.test(path))complete=false
  }
  const total=source.match(/^@\w+\.(?:route|api_route|get|post|put|delete|patch)\s*\(/gm)?.length??0
  return {routes,collisions,complete:complete&&owners.size===1&&found===total}
}

// For future files, describe only the wire names and shapes. Never include
// request values, query strings, response literals or authentication data.
export function httpContext(path:string,source:string){
  const shape=(label:string,names?:string[])=>names?.length?' '+label+' '+names.slice(0,8).join(','):''
  const lines=path.endsWith('.py')?handlerSites(source).routes.map(r=>
    r.method+' '+r.path+' → '+r.handler+shape('reads',r.reads)+shape('returns',r.returns)):
    browserRequests(path,source).map(r=>'fetch '+r.method+' '+r.path+shape('sends',r.body)+shape('reads',r.reads))
  return [...new Set(lines)].slice(0,10).join('\n').slice(0,600)
}

