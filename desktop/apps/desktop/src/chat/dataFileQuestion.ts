import {byteCount,dataCount,dataSize,fileCount} from './dataDisplay'
import type {DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import {DataVerifier} from './dataVerification'
import type {Locale} from './kinds'

// The native file picker owns this vocabulary. The collection tests compare
// this set to FORMATS in studio/data.rs, including extensions absent from a
// grant. An unsupported format must never produce a misleading zero count.
export const fileExtensions=new Set((
  'xls xlsx xlsm ods csv tsv json jsonl ndjson xml parquet arrow feather sqlite sqlite3 db duckdb '+
  'pdf docx pptx txt md markdown html htm log eml').split(' '))
const families=new Map([
  ['excel',['xls','xlsx','xlsm']],['אקסל',['xls','xlsx','xlsm']],
  ['markdown',['md','markdown']],['html',['html','htm']],['sqlite',['sqlite','sqlite3','db']]
])
type FileContext=NonNullable<DataReceipt['fileQuestion']>
type Metric=FileContext['metric']|'breakdown'
export type FileQuestion={metric:Metric,formats:string[]}

function formats(text:string,extensionsOnly:boolean){
  const result=new Set<string>()
  for(const part of text.split(/,\s*(?:and |ו[־-]? ?)?| and | ו[־-]? ?/u)){
    let tag=part.trim().replace(/^(?:ה?קו?בצי |ה?קבצים (?:מסוג|בפורמט) )/u,'')
      .replace(/^ה[־-]? ?(?=[.a-z])/u,'').replace(/ (?:files?|documents?)$/u,'')
    const exact=extensionsOnly||tag.startsWith('.')
    if(tag.startsWith('.'))tag=tag.slice(1)
    if(!exact&&!fileExtensions.has(tag)&&tag.endsWith('s'))tag=tag.slice(0,-1)
    const extensions=(!exact&&families.get(tag))||[tag]
    for(const ext of extensions){
      if(!fileExtensions.has(ext)||result.has(ext))return
      result.add(ext)
    }
  }
  return [...result]
}

// Parse only whole requests about the selected files. After stripping the
// question and scope every remaining token must belong to the format list.
const byType=/^(?:(?:relative shares?|file (?:counts?|sizes?|counts and sizes|percentages?|shares?|breakdown|distribution)|(?:percentage|share|distribution) of (?:the )?(?:selected |attached )?files) by (?:file )?|(?:counts?|sizes?|percentages?|shares?|breakdown|distribution) by file )(?:type|format|extension)$/u
const byTypeHe=/^(?:(?:הצג|הציגי|הציגו) (?:לי )?(?:את )?)?(?:מה(?:י|ו)? )?(?:ה?(?:התפלגות|חלוקת|מספר|אחוז|נפח|גודל) הקבצים (?:לפי (?:סוג(?: קובץ)?|פורמט|סיומת)|מכל סוג|בכל פורמט)|ה?חלק היחסי (?:לפי סוג קובץ|של כל סוג קובץ))$/u
const kinds:[Metric,RegExp][]=[
  ['count',/^(?:how many of (?:the |my )?(?:attached |selected )?files are|כמה מ(?:תוך )?הקבצים(?: המצורפים| שנבחרו)? הם) (.+)$/u],
  ['count',/^(?:how many|count|what(?:['’]s| is) the (?:number|count) of|כמה|מה(?:ו)? מספר|ספ(?:ור|רי)) (.+)$/u],
  ['size',/^how much (?:space|storage) do (.+) (?:take up|use|occupy)$/u],
  ['size',/^כמה (?:מקום|נפח) תופסים (.+)$/u],
  ['size',/^(?:what(?:['’]s| is) the (?:total |combined )?size(?: in bytes)? of|how (?:big|large) (?:are|is)|(?:total|combined) size of|מה(?:ו)? ה(?:גודל|נפח)(?: הכולל)? של) (.+)$/u],
  ['countShare',/^(?:what (?:percent(?:age)?|share|proportion|fraction) of (?:all |the |my )?(?:attached |selected )?files (?:are|is)|(?:איזה אחוז|כמה אחוזים?|איזה חלק) מ(?:כלל )?הקבצים(?: המצורפים| שנבחרו)? (?:הם|הינו)) (.+)$/u],
  ['sizeShare',/^(?:what (?:percent(?:age)?|share|proportion|fraction) of (?:the )?(?:total )?(?:file size|size|bytes|storage) (?:is|are|do)|(?:איזה אחוז|כמה אחוזים?|איזה חלק) מה(?:נפח|גודל)(?: הכולל)? (?:תופסים|הם)) (.+)$/u],
  ['countShare',/^מה(?:ו)? (?:(?:האחוז|חלקם|החלק היחסי) של|אחוז) (.+) מ(?:כלל |תוך )?הקבצים$/u],
  ['sizeShare',/^מה(?:ו)? (?:(?:האחוז|חלקם|החלק היחסי) של|אחוז) (.+) מ(?:כלל |תוך )?ה(?:נפח|גודל)(?: הכולל)?$/u]
]
export function fileQuestion(text:string):FileQuestion|undefined{
  const subject=text.replace(/^(?:(?:show|give|list) (?:me )?|what (?:is|are) )(?:the )?/u,'')
  if(byType.test(subject)||byTypeHe.test(text)||
    /^(?:how many files (?:of each type|of each format)|what (?:percentage|share) of (?:the )?files (?:is|are) (?:of )?each (?:type|format)|כמה קבצים (?:יש )?מכל סוג|מה ההתפלגות של סוגי הקבצים)$/u.test(text))
    return {metric:'breakdown',formats:[]}
  for(const [metric,pattern] of kinds){
    const match=pattern.exec(text)
    if(!match)continue
    let scope=match[1]
    if(metric==='count')scope=scope.replace(/ (?:are (?:there|attached|selected)|did i (?:attach|select)|have i (?:attached|selected)|do i have|יש(?: לי| כאן)?|צירפתי|בחרתי|נבחרו|צורפו)$/u,'')
      .replace(/ (?:(?:are (?:there )?)?in (?:the|this) (?:folder|collection|selection)|(?:יש )?(?:בתיקייה(?: הזאת| הזו)?|באוסף))$/u,'')
    if(metric==='sizeShare')scope=scope.replace(/ (?:take up|occupy)$/u,'')
    const selected=formats(scope.replace(/^(?:הקבצים המצורפים מסוג |(?:all )?(?:the |my |these )?(?:attached |selected )?(?:files (?:of type|with (?:the )?extension) )?)/u,'')
      .replace(/ (?:המצורפים|שצירפתי|שנבחרו|שבחרתי)$/u,''),scope.includes(' extension '))
    if(selected)return {metric,formats:selected}
  }
}

// Only this bounded display choice survives a restart. Never copy a stored
// operation, path, row or value into the next inventory request.
export function fileContext(q:FileQuestion|undefined,d:DataReceipt):FileContext|undefined{
  if(!q||typeof q!=='object'||Array.isArray(q)||!d.complete||d.limited||d.approximate||d.fallback||
    d.plan?.inventory!=='files'||d.verification?.operations!==1||d.verification.sourceTables!==0||
    !Number.isSafeInteger(d.verification.identities)||d.verification.identities<1)return
  const {metric,formats}=q
  if(Object.keys(q).length!==2||!Object.hasOwn(q,'metric')||!Object.hasOwn(q,'formats')||
    !(metric==='count'||metric==='size'||metric==='countShare'||metric==='sizeShare')||
    !Array.isArray(formats)||!formats.length||formats.length>fileExtensions.size||
    !formats.every(ext=>typeof ext==='string'&&fileExtensions.has(ext))||new Set(formats).size!==formats.length)return
  return {metric,formats:[...formats]}
}

const changes:[FileContext['metric'],RegExp][]=[
  ['count',/^(?:how many(?: are there| of them)?|(?:their |the )?(?:file )?count|כמה (?:יש|קבצים)|(?:מה )?מספר הקבצים)$/u],
  ['size',/^(?:(?:what(?:['’]s| is) )?(?:their |the )?(?:total |combined )?size|how (?:large|big) are they|how much space do they take up|(?:מה(?:ו)? )?ה(?:גודל|נפח)(?: הכולל)?(?: שלהם)?|כמה מקום הם תופסים)$/u],
  ['countShare',/^(?:(?:what |their |the |as a )?(?:share|percentage|percent) of (?:the |all )?(?:selected |attached )?files|(?:איזה |ה)?אחוז מ(?:כלל )?הקבצים|חלקם מכלל הקבצים)$/u],
  ['sizeShare',/^(?:(?:what |their |the |as a )?(?:share|percentage|percent) of (?:the )?(?:total )?(?:size|bytes|storage)|(?:איזה |ה)?אחוז מהנפח(?: הכולל)?|חלקם מהנפח(?: הכולל)?)$/u]
]
export function followFileQuestion(text:string,d:DataReceipt,expected:DataPlan):FileQuestion|undefined{
  const prior=fileContext(d.fileQuestion,d)
  if(!prior)return
  const next=/^(?:(?:and )?(?:what|how) about |and |ומה (?:לגבי |עם )|ו[־-]|ו(?=הגודל|הנפח|כמה |מה |איזה |קו?בצי ))(.+)$/u.exec(text)?.[1]
  // A bare metric needs a reference to the earlier selection. In particular
  // a percentage without its denominator can mean file count or storage.
  if(!next&&!/\b(?:their|they)\b|שלהם|הם תופסים/u.test(text))return
  const metric=(next??text).replace(/^what(?:['’]s| is) their /u,'their ')
  const change=changes.find(([,pattern])=>pattern.test(metric))
  const selected=change?prior.formats:next&&formats(next.replace(/^the /u,''),false)
  if(!selected||typeof d.version!=='string'||!d.version||!Array.isArray(d.rows)||d.rows.length>fileExtensions.size)return
  // dataTurn already checked the conversation, grants and version against
  // the active selection. Revalidate the serialized plan and receipt here.
  try{
    const verifier=new DataVerifier(d.version,false)
    verifier.verify(d,expected)
    if(verifier.summary().identities!==d.verification?.identities)return
  }catch{return}
  return {metric:change?.[0]??prior.metric,formats:selected}
}

type Amount={files:number,bytes:number}
const sum=(rows:Amount[])=>rows.reduce((a,b)=>({files:a.files+b.files,bytes:a.bytes+b.bytes}),{files:0,bytes:0})
function percentage(a:number,b:number,locale:Locale){
  // Keep the exact numerator and denominator alongside any rounded share.
  // Integer arithmetic also avoids rounding a near-boundary ratio to 100%.
  const units=BigInt(a)*10000n,total=BigInt(b)
  const rounded=(units+total/2n)/total
  if(a&&rounded===0n)return '<0.01%'
  if(a<b&&rounded===10000n)return '>99.99%'
  const fmt=new Intl.NumberFormat(locale==='he'?'he-IL':'en-US',{style:'percent',maximumFractionDigits:2})
  return (units%total?'≈':'')+fmt.format(Number(rounded)/10000)
}

export function fileAnswer(q:FileQuestion|undefined,d:DataReceipt,refs:DatasetRef[],locale:Locale){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const size=(bytes:number)=>dataSize(bytes,locale,true)+(bytes>=1024?' ('+byteCount(bytes,locale)+')':'')
  const invalid=()=>{throw Error('data_verification')}
  const total=sum(refs),rows=new Map<string,Amount>()
  if(d.total!==String(total.files)||d.matched!==d.total||!Number.isSafeInteger(total.bytes)||
    !Number.isSafeInteger(total.files)||total.files<=0||d.limited||d.plan.inventory!=='files')invalid()
  const knownCounts=refs.every(r=>r.formats),knownBytes=refs.every(r=>r.formatBytes)
  // Older grants expose only aggregate bytes. New grants let us detect
  // a transfer between formats even when the overall total is unchanged.
  for(const grant of refs){
    if(grant.formats&&grant.formatBytes){
      const counts=Object.keys(grant.formats),sizes=Object.keys(grant.formatBytes)
      if(counts.length!==sizes.length||sizes.some(key=>!grant.formats![key]))invalid()
    }
    for(const [map,expected] of [[grant.formats,grant.files],[grant.formatBytes,grant.bytes]] as const){
      if(!map)continue
      let subtotal=0
      for(const [ext,n] of Object.entries(map)){
        if(!fileExtensions.has(ext)||!Number.isSafeInteger(n)||n<0)invalid()
        subtotal+=n
      }
      if(subtotal!==expected)invalid()
    }
  }
  for(const [ext,n,b] of d.rows){
    const files=Number(n),bytes=Number(b)
    if(!ext||!fileExtensions.has(ext)||rows.has(ext)||!Number.isSafeInteger(files)||files<=0||
      !Number.isSafeInteger(bytes)||bytes<0||String(files)!==n||String(bytes)!==b)return invalid()
    if(knownBytes&&refs.reduce((a,r)=>a+(r.formatBytes![ext]??0),0)!==bytes)invalid()
    if(knownCounts){
      const grants=refs.filter(r=>r.formats![ext])
      if(grants.reduce((a,r)=>a+r.formats![ext],0)!==files)invalid()
      if(!knownBytes&&grants.every(r=>r.files===r.formats![ext])&&sum(grants).bytes!==bytes)invalid()
    }
    rows.set(ext,{files,bytes})
  }
  const checked=sum([...rows.values()])
  if(checked.files!==total.files||checked.bytes!==total.bytes)invalid()
  if(!q)return [t('Selected files','קבצים שנבחרו')+' · **'+dataCount(total.files,locale)+'**',
    t('Total size','נפח כולל')+' · **'+size(total.bytes)+'**']
  const show=({files,bytes}:Amount)=>{
    const n=fileCount(files,locale),s=size(bytes)
    const share=(a:number,b:number)=>b?' ('+percentage(a,b,locale)+')':''
    switch(q.metric){
      case 'count':return n
      case 'size':return s
      case 'countShare':return n+' / '+fileCount(total.files,locale)+share(files,total.files)
      case 'sizeShare':return total.bytes?s+' / '+size(total.bytes)+share(bytes,total.bytes):
        t('Total size is zero. The share is undefined.','הנפח הכולל הוא אפס. לא ניתן לחשב את החלק היחסי.')
      case 'breakdown':return n+share(files,total.files)+' · '+s+share(bytes,total.bytes)
    }
  }
  const keys=q.formats.length?q.formats:[...rows.keys()]
  const amounts=keys.map(key=>rows.get(key)??{files:0,bytes:0})
  const lines=keys.map((key,i)=>key.toUpperCase()+' · **'+show(amounts[i])+'**')
  if(keys.length>1||q.metric==='breakdown')lines.unshift(t('Combined','סך הכול')+' · **'+show(sum(amounts))+'**')
  return lines
}
