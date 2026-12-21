// Read only the supplied snapshot. An edge is a hint for context selection
// and choosing which earlier example to rerun. Never import project code.
const script=/\.[cm]?[jt]sx?$/i
const extensions=['.js','.mjs','.cjs','.ts','.mts','.cts','.tsx','.jsx','.json']
function resolve(files,path,spec){
  if(!/^\.\.?\//.test(spec)||/[\\?#%]/.test(spec))return
  const parts=path.split('/').slice(0,-1)
  for(const part of spec.split('/')){
    if(!part||part==='.')continue
    if(part!=='..')parts.push(part)
    else if(!parts.pop())return
  }
  const root=parts.join('/')
  if(files.has(root))return root
  if(!root||files.has(root+'/package.json'))return
  let found
  for(const ext of extensions)for(const stem of [root,root+'/index']){
    if(!files.has(stem+ext))continue
    if(found)return // Ambiguous in the absence of a resolver configuration.
    found=stem+ext
  }
  return found
}

// Recognize literal ESM imports/re-exports and simple CommonJS bindings.
// Skip comments, quoted code, type-only declarations and computed paths.
const bindings=[
  /import\b(?!\s+type\b)(?:[\w$*,{}\s]{1,600}?\bfrom\b)?/,
  /export\s+(?:\{[^}]{1,600}\}|\*(?:\s+as\s+[\w$]+)?)\s*from/,
  /(?:(?:const|let|var)\s+[\w{},:$\s]{1,300}=\s*)?require\s*(\()/
]
const literal=/\s*(["'])(\.\.?\/[^\\'"\r\n]{1,512})\2/
const ignored=/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|(?![\s\S]))|"(?:[^"\\\r\n]|\\[\s\S])*"?|'(?:[^'\\\r\n]|\\[\s\S])*'?|\x60(?:[^\x60\\]|\\[\s\S])*\x60?/
const scan=new RegExp(/(?:^|;)[ \t]*/.source+'(?:'+bindings.map(b=>b.source).join('|')+')'+
  literal.source+'|'+ignored.source,'gm')
function links(files,path,source){
  const providers=new Set()
  // A single left-to-right pass consumes quoted strings and comments
  // before any directive inside them can become a match.
  let seen=0
  for(const m of source.matchAll(scan)){
    if(!m[3])continue
    if(++seen>128)break
    if(m[1]&&!/^\s*\)/.test(source.slice(m.index+m[0].length)))continue
    if(/^(?:;)?\s*(?:import|export)\s*\{/.test(m[0])&&
       m[0].split('{')[1].split('}')[0].split(',').every(s=>!s.trim()||/^\s*type\s+/.test(s)))continue
    const provider=resolve(files,path,m[3])
    if(provider&&provider!==path)providers.add(provider)
  }
  return providers
}

// Bound parsing independently of project size. Cache only inside this call.
// Nodes that exceed the budget simply provide no structural evidence.
export function dependencyGraph(files){
  const cache=new Map(),empty=new Set()
  let remaining=262144
  function imports(path){
    if(cache.has(path))return cache.get(path)
    const text=files.get(path)
    if(!text||!script.test(path)||!remaining||cache.size>=128)return empty
    const source=text.slice(0,Math.min(remaining,32768))
    remaining-=source.length
    const edges=links(files,path,source)
    cache.set(path,edges)
    return edges
  }
  function distance(path,changed){
    if(changed.has(path))return 0
    const seen=new Set([path])
    let layer=[path]
    for(let step=1;step<=3&&layer.length;step++){
      const next=[]
      for(const source of layer)for(const target of imports(source)){
        if(changed.has(target))return step
        if(!seen.has(target)){next.push(target);seen.add(target)}
      }
      layer=next
    }
    return Infinity
  }
  return {imports,distance}
}
