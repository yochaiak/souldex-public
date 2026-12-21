import type {Files} from './kinds'

export const maxFiles=2048, maxFileBytes=512*1024, maxBytes=8*1024*1024
const encoder=new TextEncoder()
export const bytes=(s:string)=>encoder.encode(s).length
const excluded=/^(?:node_modules|vendor|dist|target|coverage|build|__pycache__|cache|venv|env|private|secrets?|credentials?|\.git|\.private|\.env|__proto__|constructor|prototype|con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu
const sensitive=/(?:\.(?:p12|pfx|pem|key|keystore|crt|cer|db|sqlite3?|der|gpg|dylib|dll|exe|zip|wasm|lock)|^id_(?:rsa|dsa|ed25519|ecdsa)(?:\.pub)?|^package-lock\.json|^pnpm-lock\.yaml|^npm-shrinkwrap\.json)$/iu
const reserved=/(?:^|[._ -])(?:credentials?|secrets?|private[-_ ]?keys?|access[-_ ]?tokens?|passwords?|api[-_ ]?keys?|dotenv|env)(?:[._ -]|$)/iu
export function validPath(path:string){
  if(!path||bytes(path)>512||path.split('/').length>20)return false
  return path.split('/').every(part=>{
    const name=part.normalize('NFKC')
    return !!name && bytes(part)<=255 && name===name.trim() && !name.startsWith('.') && !name.endsWith('.') &&
      !/[\p{C}\/\\:\u2028\u2029\u2044\u2215?*<>|"]/u.test(name) && !excluded.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(name) && !sensitive.test(name) && !reserved.test(name)
  })
}
const binary=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
const credential=/(?:-----BEGIN [^-\n]{0,48}PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}|\bxox[baprs]-[A-Za-z0-9-]{10,}|(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/[^/\s@]+:[^/\s@]+@|\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*["']?\s*[:=]\s*["'][^"'\s]{8,}["'])/iu
export const safeText=(s:string)=>typeof s==='string'&&!binary.test(s)&&!credential.test(s)&&bytes(s)<=maxFileBytes
export function validateProject(files:Files){
  const paths=Object.keys(files)
  if(!paths.length||paths.length>maxFiles) throw Error('project_count')
  const seen=new Map<string,string>()
  let total=0
  for(const path of paths){
    if(!validPath(path)||!safeText(files[path]))throw Error('project_invalid')
    total+=bytes(files[path])
    if(total>maxBytes)throw Error('project_size')
    const parts=path.split('/')
    for(let i=1;i<=parts.length;i++){
      const prefix=parts.slice(0,i).join('/')
      const key=prefix.normalize('NFKC').toLowerCase()
      const identity=prefix+(i===parts.length?'':'/')
      if(seen.has(key)&&seen.get(key)!==identity)throw Error('project_collision')
      seen.set(key,identity)
    }
  }
}

// A single nested entry point can be mounted at the virtual root. Keep
// sibling directories private and never guess between multiple sites.
export function previewTree(files:Files){
  const entries=Object.keys(files).filter(p=>p.endsWith('/index.html')&&files[p])
  const root=files['index.html']?'':entries.length===1?entries[0].slice(0,-'index.html'.length):undefined
  if(root===undefined)return
  const assets=Object.entries(files).filter(([path])=>
    path.startsWith(root)&&/\.(?:html|css|js|mjs|json|svg|txt|csv|md|webmanifest)$/.test(path)&&
    path.length<=180&&path.split('/').length<=12&&path.split('/').every(part=>/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(part)))
  if(assets.length>64||assets.reduce((s,[,v])=>s+bytes(v),0)>2*1024*1024)return
  const result=Object.fromEntries(assets.map(([path,text])=>[path.slice(root.length),text]))
  if(!result['index.html']||bytes(JSON.stringify(result))>2400000)return
  return {root,assets:result}
}

export function previewFiles(files:Files):Files|undefined{
  return previewTree(files)?.assets
}

// Keep top-level files together and compare every numeric part. Break
// collation ties by the full path so reversing a comparison keeps its order.
const pathOrder=new Intl.Collator('en',{numeric:true})
export function comparePaths(a:string,b:string){
  return Number(a.includes('/'))-Number(b.includes('/'))||
    pathOrder.compare(a,b)||(a<b?-1:a>b?1:0)
}

export const changedPaths=(a:Files,b:Files)=>[...new Set([...Object.keys(a),...Object.keys(b)])]
  .filter(path=>a[path]!==b[path]).sort(comparePaths)

// The byte counts cover the complete changed files on each side, including
// added/deleted files. A missing path and a present, empty file are distinct.
export function changeCounts(before:Files,after:Files){
  let added=0,removed=0,modified=0,beforeBytes=0,afterBytes=0
  for(const path of changedPaths(before,after)){
    if(!Object.hasOwn(before,path))added++
    else if(!Object.hasOwn(after,path))removed++
    else modified++
    if(Object.hasOwn(before,path))beforeBytes+=bytes(before[path])
    if(Object.hasOwn(after,path))afterBytes+=bytes(after[path])
  }
  return {added,removed,modified,beforeBytes,afterBytes}
}
