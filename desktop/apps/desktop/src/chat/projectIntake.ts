import {maxBytes,maxFileBytes,maxFiles,safeText,validPath} from './projectFiles'
import {excludedIn} from './selectionExclusion'

export type PickedFile={name:string;size:number;file:File}
export type ReadIssue='binary'|'credential'|'encoding'|'changed'|'unreadable'
export type Omission=ReadIssue|'unsupported'|'tooLarge'|'duplicate'|'unselected'
export type ProjectSelection={title:string;items:PickedFile[];excluded:number;unscanned:number;filtered:[string,Omission][]}
const scanLimit=30000
const control=/[\p{C}\u2028\u2029]/u
const textFile=/^(?:readme|makefile|gemfile|rakefile|dockerfile|procfile|license|changelog|.*\.(?:js|cjs|mjs|jsx|ts|tsx|mts|cts|vue|svelte|astro|html?|css|scss|sass|less|svg|jsonc?|yaml|yml|toml|ini|xml|txt|mdx?|rst|rs|go|mod|py|pyi|rb|php|c|cc|cpp|hpp|h|kt|kts|java|scala|swift|cs|fs|dart|lua|sh|bash|zsh|fish|sql|graphql|gql|r|jl|exs?|hs|clj|gradle|proto|prisma|cmake|properties|pl|pm|conf|webmanifest|vue|sln|csproj|zig))$/i
const skip=/^(?:hidden|private|secrets?|keys?|temp|venv|tmp|logs?|backups?|caches?|cachedata|generated|vendor|bower_components|credentials?|certs?|dist|build|coverage|node_modules|__pycache__|deriveddata|target|artifacts?|pods|samples-data|databases?|dumps?|wallets?|cloudstorage|keychains?)$/i
const sensitive=/(?:secret|credential|passwd|password|passphrase|apikey|accesstoken|privatekey|publickey|keystore|keyring|keychain|mnemonic|cookie|vault|oauth|payroll|privateconfig|personaldata|banking|creditcard|patient|healthrecord|סיסמ|סודות|אשראי|מפתחות)/iu
const keys=/(?:^|[._ -])(?:token[s]?|keys?|local|environment|auth|prod|production|sessions?|users?|accounts?|authdata|environment|dotenv|env|generated|min|bundle|backup|rsa|ssh|cert|crt|pem|pfx|p12|pkcs12|lock)(?:$|[._ -])/i
// Token prefixes also occur in source that validates them. Require payload
// characters. Quoted assignments still match even if the value starts with '/'.
const token=/(?:\b(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[a-z0-9]{20}|github_pat_[a-z0-9_]|xox[baprs]-[a-z0-9]|sk-(?:(?:live|test|proj)[-_][a-z0-9]|[a-z0-9]{16})|\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,})/iu
const confidential=/(?:-----BEGIN [^-\n]{0,64}(?:KEY|CERTIFICATE)|(?:https?|ssh|postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^/\s@]+@)/iu
const assignment=/(?:api[_ -]?key|access[_ -]?token|secret|password|passwd|client[_ -]?secret|private[_ -]?key|database[_ -]?url|authorization)\s*["']?\s*[:=]\s*(?:["'\x60][^\s"'\x60]{4}|(?!\/[(\[\\^])[^\s"'\x60]{4})/iu
const invalidControl=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u
function privatePart(part:string) {
  const name=part.normalize('NFKC')
  return !name || name.startsWith('.') || name.endsWith('.') || name!==name.trim() ||
    control.test(name) || /[\\\/:%@?*~<>|"]/.test(name) || skip.test(name) ||
    sensitive.test(name.replace(/[. _-]+/g,'')) || keys.test(name) || token.test(name)
}
export function inspectSelection(list:FileList):ProjectSelection {
  const title=list[0]?.webkitRelativePath.split('/')[0]||''
  const paths=new Map<string,PickedFile|null>()
  const filtered:[string,Omission][]=[]
  const limit=Math.min(scanLimit,list.length)
  const excluded=excludedIn(list)
  if (title && !privatePart(title)) for(let i=0;i<limit;i++){
    const file=list[i]
    if(excluded(file))continue
    const parts=file.webkitRelativePath.split('/')
    if(parts.shift()!==title || parts.at(-1)!==file.name || parts.length>20 || parts.some(privatePart))continue
    const name=parts.join('/')
    // Keep hidden, sensitive, ambiguous native links and unsafe paths out of
    // the renderer entirely. Only previously vetted relative paths can appear.
    if(!validPath(name)||!Number.isSafeInteger(file.size)||file.size<0||/symlink/i.test(file.type))continue
    if(!textFile.test(file.name)||/^(?:audio|image|video|font)\//i.test(file.type)){
      filtered.push([name,'unsupported'])
      continue
    }
    if(file.size>maxFileBytes){filtered.push([name,'tooLarge']);continue}
    const key=name.normalize('NFKC').toLowerCase()
    const previous=paths.get(key)
    if(previous!==undefined){
      if(previous)filtered.push([previous.name,'duplicate'])
      filtered.push([name,'duplicate'])
      paths.set(key,null)
    }else paths.set(key,{file,name,size:file.size})
  }
  const items=Array.from(paths.values()).filter((item):item is PickedFile=>!!item)
    .sort((a,b)=>Number(a.name.includes('/'))-Number(b.name.includes('/'))||a.name.localeCompare(b.name))
  return {title:items.length ? title.slice(0,64) : '',items,excluded:limit-items.length,unscanned:list.length-limit,filtered}
}
export function withinLimit(items:PickedFile[]) {
  const selection=new Set<string>()
  let size=0
  for(const item of items) {
    if(selection.size===maxFiles)break
    if(size+item.size>maxBytes)continue
    selection.add(item.name)
    size+=item.size
  }
  return selection
}

// Browser File objects can become unreadable after selection. Only attach the
// exact decoded bytes shown at final review. Do not reopen them during import.
export async function readSelection(items:PickedFile[],signal:AbortSignal,progress:(n:number)=>void,
  omitted?:(path:string,issue:ReadIssue)=>void){
  const result=new Map<string,string>()
  if(!items.length || withinLimit(items).size!==items.length) throw Error('limit')
  for(let i=0;i<items.length;i+=8) {
    signal.throwIfAborted()
    const batch=await Promise.all(items.slice(i,i+8).map(async (item):Promise<{name:string;text:string}|{name:string;issue:ReadIssue}>=>{
      const {name}=item
      try {
        const data=await item.file.arrayBuffer()
        if(signal.aborted || data.byteLength!==item.size)return {name,issue:'changed'}
        let text:string
        try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}
        catch {return {name,issue:'encoding'}}
        if(invalidControl.test(text))return {name,issue:'binary'}
        if(!safeText(text)||token.test(text)||confidential.test(text)||assignment.test(text))return {name,issue:'credential'}
        return {name,text}
      } catch {return {name,issue:'unreadable'}}
    }))
    signal.throwIfAborted()
    for (const item of batch) {
      if('issue' in item)omitted?.(item.name,item.issue)
      else result.set(item.name,item.text)
    }
    progress(i+batch.length)
  }
  return result
}
export function fileBytes(size:number) {
  if(size<1024)return size+' B'
  if(size<1048576)return Math.ceil(size/1024)+' KiB'
  return (size/1048576).toFixed(2)+' MiB'
}
