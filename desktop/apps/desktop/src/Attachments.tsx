import { useRef, useState } from 'react'
import { ChevronDown, FileCode2, FileCheck2, HardDrive, Plus, RefreshCw, Upload, X } from 'lucide-react'
import type { AttachedFiles, Locale } from './engine'
import type { Copy } from './copy'
import { FolderPicker } from './FolderPicker'
import { excludedIn } from './chat/selectionExclusion'
import { bytes, limits, size, validFile, validText } from './attachmentScope'
import './dependencies.css'

type Pick = { name:string; text:string }
type PickKey = 'source'|'test'
type Issue = { name:string; reason:string }
const accept='.ts,.js,.mts,.mjs'
const labels={
  en:{
    title:'Read-only dependencies', add:'Add files', remove:'Remove', preview:'Preview',
    help:'Optional files from the same folder. Up to 12 files, 48 KiB each and 160 KiB total.',
    duplicate:'A selected file already has this name. Remove it or choose a different file.',
    count:'Choose up to 12 dependencies.', single:'Each dependency must be 1 byte to 48 KiB.',
    total:'Dependencies must fit within 160 KiB in total.',
  },
  he:{
    title:'קובצי עזר לקריאה בלבד', add:'הוספת קבצים', remove:'הסרת', preview:'תצוגה מקדימה של',
    help:'אפשר לצרף עד 12 קבצים מאותה תיקייה, עד 48 KiB לקובץ ועד 160 KiB בסך הכול.',
    duplicate:'כבר נבחר קובץ בשם הזה. אפשר להסיר אותו או לבחור קובץ אחר.',
    count:'אפשר לצרף עד 12 קובצי עזר.', single:'גודל קובץ עזר צריך להיות בין בית אחד ל־48 KiB.',
    total:'הגודל הכולל של קובצי העזר מוגבל ל־160 KiB.',
  },
}

async function readFile(file:File):Promise<Pick | undefined> {
  try {
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer())
    if(!validText(text))return
    return {name:file.name,text}
  } catch { return }
}

export function Attachments({t,locale,input,save,remove}:{
  t:Copy; locale:Locale; input?:AttachedFiles; save:(files:AttachedFiles)=>void; remove:()=>void
}) {
  const l=labels[locale]
  const picker=useRef<HTMLInputElement>(null)
  const [folder,setFolder]=useState(!!input?.tree)
  const [files,setFiles]=useState<Partial<Record<PickKey,Pick>>>(input&&!input.tree?{
    source:{name:input.target,text:input.source}, test:{name:input.test_name,text:input.test},
  }:{})
  const [dependencies,setDependencies]=useState<Pick[]>(input?.tree?[]:input?.dependencies??[])
  const [issues,setIssues]=useState<Issue[]>([])
  const [reading,setReading]=useState(false)
  const {source,test}=files
  const used=dependencies.reduce((n,file)=>n+bytes(file),0)

  const choose=async (key:PickKey|'dependency',selection:File[])=>{
    if(!selection.length || reading)return
    setReading(true)
    setIssues([])
    // Commit a replacement only after it has passed every check. Existing files
    // keep their original names and bytes even if a later selection fails.
    const taken=new Set(dependencies.map(f=>f.name.toLowerCase()))
    if(key!=='source' && source)taken.add(source.name.toLowerCase())
    if(key!=='test' && test)taken.add(test.name.toLowerCase())
    const accepted:Pick[]=[]
    const rejected:Issue[]=[]
    const excluded=excludedIn(selection)
    let total=used
    for(const file of selection) {
      if(excluded(file)){rejected.push({name:'',reason:t.invalidName});continue}
      const {name}=file
      const id=name.toLowerCase()
      if(key==='dependency' && dependencies.length+accepted.length>=limits.count){
        rejected.push({name:'',reason:l.count})
        break
      }
      if(!validFile(name)){rejected.push({name,reason:t.invalidName});continue}
      if(taken.has(id)){rejected.push({name,reason:l.duplicate});continue}
      if(!file.size || file.size>limits[key]){
        rejected.push({name,reason:key==='dependency'?l.single:t.fileSize})
        continue
      }
      if(key==='dependency' && total+file.size>limits.total){rejected.push({name,reason:l.total});continue}
      const candidate=await readFile(file)
      if(!candidate){rejected.push({name,reason:t.invalidText});continue}
      accepted.push(candidate)
      taken.add(id)
      total+=file.size
    }
    if(accepted.length) {
      if(key==='dependency')setDependencies(prev=>[...prev,...accepted])
      else setFiles(prev=>({...prev,[key]:accepted[0]}))
    }
    setIssues(rejected)
    setReading(false)
  }

  return <>
    <FolderPicker active={folder} toggle={setFolder} disabled={reading} locale={locale} input={input} save={save} remove={remove}/>
    {!folder && <>
    <p>{t.inputDetails}</p>
    {(['source','test'] as const).map(key=>
      <FileSlot key={key} file={files[key]} kind={key} t={t} disabled={reading} onPick={file=>void choose(key,[file])}/>
    )}
    <section className="dependencies" aria-label={l.title}>
      <input type="file" hidden multiple accept={accept} aria-label={l.title} ref={picker} disabled={reading}
        onChange={e=>{void choose('dependency',Array.from(e.currentTarget.files??[]));e.currentTarget.value=''}}/>
      <div className="row">
        <strong>{l.title}</strong>
        <button type="button" className="outline" disabled={reading||dependencies.length===limits.count}
          onClick={()=>picker.current?.click()}><Plus size={15} aria-hidden/>{l.add}</button>
      </div>
      <p>{l.help}</p>
      {dependencies.length>0 && <>
        <div className="dependencyList">
          {dependencies.map(file=><div className="dependency" key={file.name}>
            <details>
              <summary aria-label={l.preview+' '+file.name}>
                <ChevronDown size={15} aria-hidden/><bdi dir="ltr">{file.name}</bdi>
                <small dir="ltr">{size(bytes(file))}</small>
              </summary>
              <pre dir="ltr" tabIndex={0}>{file.text}</pre>
            </details>
            <button type="button" disabled={reading} aria-label={l.remove+' '+file.name} title={l.remove+' '+file.name}
              onClick={()=>{setDependencies(prev=>prev.filter(f=>f.name!==file.name));setIssues([])}}>
              <X size={16} aria-hidden/>
            </button>
          </div>)}
        </div>
        <small role="status" dir="ltr">{dependencies.length} / {limits.count} · {size(used)} / 160 KiB</small>
      </>}
    </section>
    {!!issues.length && <div className="fileError attachmentIssues" role="alert">
      <div>{issues.map(({name,reason},i)=>
        <p key={i}>{name && <><bdi dir="ltr">{name}</bdi> · </>}{reason}</p>)}</div>
      <button type="button" aria-label={t.dismiss} title={t.dismiss} onClick={()=>setIssues([])}><X size={16} aria-hidden/></button>
    </div>}
    <p className="privacy"><HardDrive size={16}/>{t.privateCopy}</p>
    <footer className="row">
      {input && <button className="textLink" disabled={reading} onClick={remove}>{t.removeFiles}</button>}
      <button type="button" className="primary" disabled={!source||!test||reading||!!issues.length}
        onClick={()=>source&&test&&save({target:source.name,source:source.text,test_name:test.name,test:test.text,
          ...(dependencies.length?{dependencies}:{})})}>{t.attachBoth}</button>
    </footer>
    </>}
  </>
}

function FileSlot({kind,t,file,disabled,onPick}:{
  kind:PickKey;t:Copy;file?:Pick;disabled:boolean;onPick:(file:File)=>void
}) {
  const ref=useRef<HTMLInputElement>(null)
  const label=kind==='source'?t.module:t.testFile
  return <section className="fileSlot">
    <input type="file" hidden accept={accept} aria-label={label} ref={ref} disabled={disabled}
      onChange={e=>{const file=e.currentTarget.files?.[0];if(file)onPick(file);e.currentTarget.value=''}}/>
    <div className="row">
      {kind==='source'?<FileCode2 size={21}/>:<FileCheck2 size={21}/>}
      <div><strong>{label}</strong>
        {file?<bdi dir="ltr">{file.name}</bdi>:<small dir="ltr">{limits[kind]/1024} KiB · UTF-8</small>}</div>
      <button type="button" className="outline" disabled={disabled} onClick={()=>ref.current?.click()}
        aria-label={label}>{file?<RefreshCw size={15}/>:<Upload size={15}/>}{file?t.replace:t.choose}</button>
    </div>
    {file&&<details key={file.name}><summary>{t.inspect}</summary><pre dir="ltr" tabIndex={0}>{file.text}</pre></details>}
  </section>
}
