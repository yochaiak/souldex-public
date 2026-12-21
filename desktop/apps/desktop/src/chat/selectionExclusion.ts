// WebKit exposes the selected file names and optional relative paths only.
// Index markers before applying any display, ranking or read limits. A marker
// with no supplied parent excludes that entire one-shot selection.
const marker=(name:string)=>/^(?:SOULDEX-EXCLUDE|\.souldex-exclude)$/i.test(name)
const key=(path:string)=>path.normalize('NFC').toLowerCase()

export function excludedIn(list:ArrayLike<File>){
  const roots=new Set<string>()
  for(let i=0;i<list.length;i++){
    const file=list[i]
    if(!marker(file.name))continue
    const raw=file.webkitRelativePath||''
    const end=raw.lastIndexOf('/')
    roots.add(end>0&&raw.slice(end+1)===file.name?key(raw.slice(0,end)):'')
  }
  return (file:File)=>{
    if(roots.has('')||marker(file.name))return true
    if(!roots.size)return false
    const path=key(file.webkitRelativePath||'')
    if(!path)return true
    for(let end=path.indexOf('/');end>=0;end=path.indexOf('/',end+1)){
      if(roots.has(path.slice(0,end)))return true
    }
    return false
  }
}
