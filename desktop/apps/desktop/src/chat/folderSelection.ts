import { terms, overlap } from './pantheon-source.js'
import type { Attachment } from './kinds'
import {excludedIn} from './selectionExclusion'

// This module only sees File objects selected by the user. No native paths,
// recursive API, links, project state, or fallback reads of neighbouring files.
const bytes = (value:string)=>new TextEncoder().encode(value).length
const maxEntries=10000
const maxOne=128*1024
export const maxFiles=8
export const maxRead=512*1024
const maxExcerpt=12400
const maxPaths=48
const manifest=/^(?:package\.json|tsconfig\.json|cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|requirements\.txt|build\.gradle(?:\.kts)?|pubspec\.yaml)$/i
const source=/\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|html?|css|s[ac]ss|less|rs|py|go|rb|kt|kts|swift|java|cs|h|hpp|c|cc|cpp|dart|scala|php|lua|md|mdx|rst|ex|exs|elm|clj|hs|fs|sol|astro|r)$/i
const generated=/^(?:node_modules|bower_components|vendor|dependencies|packages_cache|tmp|temp|venv|env|build|builds|dist|out|target|obj|bin|coverage|__pycache__|__snapshots__|generated|deriveddata|artifacts?|logs?|traces?|data|seeds?|dumps?|backups?|private|cache|caches|pods|pods-project|library|downloads|documents|desktop|applications|icloud|cloudstorage|keychains?|certs?|ssh|keystores?|wallets?)$/i
const restricted=/(?:secret|credential|passwd|password|passphrase|passwords|apikey|accesstoken|signingkey|privatekey|publickey|keystore|cookie|keychain|keyring|oauth|bearer|sshkey|personaldata|piidata|patient|healthrecord|payroll|banking|creditcard|taxreturn|provisioning|vault|mnemonic|סיסמ|סוד|מפתחות|אשראי)/iu
const reserved=/(?:^|[._ -])(?:keys?|token[s]?|env|dotenv|environment|local|auth|users?|session[s]?|accounts?|backup|credentials?|configlocal|prod|production|data|clientsecret|private|sensitive|id_rsa|id_ed25519|generated|bundle|min|lock|pem|crt|pfx|p12|cert|csr|licen[cs]e|sourcemap|d\.ts)(?:[._ -]|$)/i
const possibleSecret=/(?:-----BEGIN [^-\n]{0,64}(?:KEY|CERTIFICATE)|(?:https?|ssh|postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/[^/\s@]+@|\b(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[a-z0-9]{20}|github_pat_|sk-(?:live|test|proj|[a-z0-9]{16})|xox[baprs]-|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}|\bBearer\s+\S{6}|[a-z0-9+\/_=-]{52}|\b[0-9a-f]{32,}\b)/iu
const sensitiveText=/(?:password|p[wa]sswd|passwd|passphrase|secret|credentials?|[a-z_]*token|private[_ -]?key|api[_ -]?key|access[_ -]?key|authorization|database[_ -]?url|session[_ -]?id|cookie|mnemonic|סיסמ[הא]|סוד)\s*["']?\s*[:=](?![=>])|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b(?:\d[ -]?){13,19}\b/iu

function eligible(file:File,path:string) {
  if (!file.size || file.size>maxOne || file.type.toLowerCase().includes('symlink') ||
      /^(?:audio|video|image|font)\//.test(file.type)) return false
  const parts=path.split('/')
  if (parts.length<2 || parts.length>14 || bytes(path)>240 || parts.at(-1)!==file.name) return false
  for (const original of parts) {
    const name=original.normalize('NFKC')
    if (!name || name.startsWith('.') || name!==name.trim() || name.endsWith('.') ||
        /[\p{C}\\\/:~%@*?"<>|\u2028\u2029]/u.test(name) || generated.test(name) ||
        reserved.test(name) || restricted.test(name.replace(/[\s._-]/gu,'')) || possibleSecret.test(name)) return false
  }
  return manifest.test(file.name) || source.test(file.name)
}

export type Candidate={file:File; path:string; score:number}
function keywords(value:string) {
  return terms(value.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[\\/._-]/g,' '))
}
export function candidates(list:FileList,question:string){
  const result:Candidate[]=[]
  const seen=new Set<string>()
  const duplicated=new Set<string>()
  const query=keywords(question)
  const excluded=excludedIn(list)
  for (let i=0;i<Math.min(list.length,maxEntries);i++) {
    const file=list[i]
    if(excluded(file))continue
    const raw=file.webkitRelativePath
    if (!raw || !eligible(file,raw)) continue
    const path=raw.slice(raw.indexOf('/')+1)
    const id=path.normalize('NFKC').toLowerCase()
    if (seen.has(id)) { duplicated.add(id); continue }
    seen.add(id)
    const base=file.name
    const docs=/^readme\.(?:md|mdx|rst)$/i.test(base)
    const main=/^(?:index|main|app|lib|server|entry|routes?)\./i.test(base)
    const score=12*overlap(query,keywords(base))+6*overlap(query,keywords(path))+
      (docs?7:manifest.test(base)?6:main?3:0)-path.split('/').length*.08
    result.push({file,path,score})
  }
  const items=result.filter(item=>!duplicated.has(item.path.normalize('NFKC').toLowerCase()))
    .sort((a,b)=>b.score-a.score || (a.path<b.path?-1:1)).slice(0,maxPaths)
  return {items,omitted:list.length-items.length}
}

export function suggested(items:Candidate[]) {
  const picked:Candidate[]=[]
  let bytes=0
  for (const item of items) {
    if (picked.length>=maxFiles) break
    if (bytes+item.file.size<=maxRead) {
      picked.push(item)
      bytes+=item.file.size
    }
  }
  return picked
}

function excerpt(text:string,query:Set<string>,budget:number) {
  const lines=text.split(/\r\n?|\n/)
  const sizes=lines.map(line=>bytes(line)+1)
  let center=0, best=0
  if (query.size) for (let i=0;i<lines.length;i+=5) {
    const score=overlap(query,keywords(lines.slice(i,i+5).join(' ')))
    if (score>best) {center=i; best=score}
  }
  let from=center, to=center+1, left=budget-sizes[center]
  if (left<0) return
  // Alternate a little leading context with more of the following block.
  while (to<lines.length || from>0) {
    const up=from>0 && (to===lines.length || (to-center)>3*(center-from))
    left-=sizes[up?from-1:to]
    if (left<0) break
    if (up) from--
    else to++
  }
  return {start:from+1,body:lines.slice(from,to).join('\n').trimEnd()}
}

export async function collect(items:Candidate[],question:string,existing:Attachment[],signal:AbortSignal) {
  const spare=256*1024-existing.reduce((sum,item)=>sum+bytes(item.text),0)
  const budget=Math.min(maxExcerpt,spare)
  if (items.length<1 || items.length>maxFiles || existing.length>=5 ||
      items.reduce((n,i)=>n+i.file.size,0)>maxRead || budget<512) throw Error('limit')
  const selected:{path:string;start:number;body:string}[]=[]
  const query=keywords(question)
  const perFile=Math.floor((budget-100)/items.length)
  for (const {file,path} of items) {
    signal.throwIfAborted()
    const raw=file.webkitRelativePath
    if (!eligible(file,raw) || path!==raw.slice(raw.indexOf('/')+1)) continue
    let text:string
    try {
      const data=await file.arrayBuffer()
      signal.throwIfAborted()
      if (data.byteLength!==file.size) continue
      text=new TextDecoder('utf-8',{fatal:true}).decode(data)
    } catch { continue }
    if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}]|[^\r\n]{1100}/u.test(text) ||
        possibleSecret.test(text) || sensitiveText.test(text)) continue
    const piece=excerpt(text,query,perFile-2*bytes(path)-48)
    if (piece?.body.trim()) selected.push({path,...piece})
  }
  signal.throwIfAborted()
  if (!selected.length) return
  const tree=selected.map(item=>item.path).sort().join('\n')
  const sections=selected.map(piece=>'--- '+piece.path+' · L'+piece.start+'\n'+piece.body)
  const text=['Project files (selection)\n'+tree,...sections].join('\n\n')
  if (bytes(text)>budget) throw Error('limit')
  const taken=new Set(existing.map(item=>item.name.toLowerCase()))
  let name='project-excerpts.txt'
  for(let i=2;taken.has(name);i++) name='project-excerpts-'+i+'.txt'
  return {file:{name,text},included:selected.length}
}
