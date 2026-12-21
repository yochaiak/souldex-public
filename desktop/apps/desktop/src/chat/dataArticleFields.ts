import type {DataCitation,DataReceipt} from './dataTypes'

const normalized=(s:string)=>s.normalize('NFKC').trim().replace(/\s+/gu,' ')
const offset=(c:DataCitation)=>Number(c.location.split(' · +')[1]??0)
const name=/^[\p{L}\p{M}]+(?:[’'-][\p{L}\p{M}]+)*\.?(?: [\p{L}\p{M}]+(?:[’'-][\p{L}\p{M}]+)*\.?){1,10}$/u
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
const authorLabel='(?:(?:[Aa]uthors?|מחברים?)\\s*[:：]\\s*)?'
const marker='\\s*(?:(?:ID|ORCID)?[1-9]\\d?(?:,\\d{1,2})*|[*†‡☯]+)[*†‡☯]*'
const suffix='(?:'+marker+')?'
const footer=/^(?<journal>\p{L}[\p{L}\p{M} .'’&/–-]{1,130}) \| https?:\/\/(?:dx\.)?doi\.org\/(?<doi>10\.\d{4,9}\/[a-z0-9][-a-z0-9._;():/]*)(?: (?<date>(?:[A-Za-z]{3,9} [1-9]\d?, [12]\d{3}|[1-9]\d? [A-Za-z]{3,9} [12]\d{3}|[12]\d{3}-\d{2}-\d{2})))? (?<page>[12]) \/ (?<total>[1-9]\d{0,4})$/iu

function authorNames(value:string){
  if(typeof value!=='string'||!value||Array.from(value).length>2048||/\p{C}/u.test(value))return
  const names=value.split(',').map(normalized)
  if(names.length<=64&&new Set(names).size===names.length&&names.every(n=>name.test(n)))return names
}
function byline(text:string,names:string[],separate:boolean){
  const first=authorLabel+escape(names[0])
  const separator=separate?suffix+'(?:,\\s*| and | ו[־-]? ?)':
    '(?:'+marker+',\\s*|'+suffix+'(?: and | ו[־-]? ?))'
  const pattern=names.length===1?first+suffix+'$':first+separator+escape(names[1])+suffix+'(?=,| and | ו[־-]? |$)'
  return new RegExp('^'+pattern,'u').test(normalized(text))
}
function printedJournal(c:DataCitation,page:number){
  const lines=c.text.split('\n').map(normalized),last=lines.at(-1)??''
  const m=footer.exec(last)?.groups
  if(!m||lines.length<2||lines.length>4||m.page!==String(page)||Number(m.total)<2||
    lines[0].toLowerCase()!==m.journal.toLowerCase())return
  return {journal:m.journal,doi:m.doi.toLowerCase(),date:m.date??'',total:m.total}
}

// Field values are recovered from ordered printed evidence bound to the
// proven first-page title. Every additional reference is local to this
// receipt and belongs to the same PDF source.
export function verifiedArticleField(d:DataReceipt,heading:DataCitation){
  const proof=d.articleFieldProof
  if(!proof)return
  const fail=()=>{throw Error('data_verification')}
  if(d.plan.articleField!==proof.kind||!d.titleProof||d.plan.articleTitle!==undefined||!Array.isArray(proof.refs)||
    proof.refs.length!==(proof.kind==='firstAuthor'?1:2)||d.citations.length!==d.titleProof.heading+proof.refs.length||
    proof.refs.some((i,n)=>!Number.isSafeInteger(i)||i!==d.titleProof!.heading+n+1))return fail()
  const cites=proof.refs.map(i=>d.citations[i-1])
  if(cites.some(c=>!c||c.id!==heading.id||c.name!==heading.name||c.ocr||
    !/^page [12](?: · \+[1-9]\d{0,4})?$/u.test(c.location)||!c.text||
    Array.from(c.text).length>600||/\p{C}/u.test(c.text.replace(/\r?\n|\t/gu,''))||
    !Number.isSafeInteger(c.passage)||c.passage!<1))return fail()
  const [first,second]=cites
  const afterHeading=offset(first)-offset(heading)-Array.from(heading.text).length
  if(first.section!==1||!/^page 1(?: |$)/u.test(first.location)||afterHeading<=0)return fail()
  if(proof.kind==='firstAuthor'){
    const names=authorNames(proof.info)
    if(!names||!Array.isArray(proof.creators)||!proof.creators.length||proof.creators.length>64||
      proof.creators.some(n=>typeof n!=='string')||first.passage!==heading.passage||afterHeading>64||
      first.text.split('\n').length>4||proof.creators.join(', ')!==names.join(', ')||
      proof.creators.length>1&&(proof.creators.length!==names.length||proof.creators.some((n,i)=>n!==names[i]))||
      !byline(first.text,names,proof.creators.length>1))return fail()
    return {value:names[0],refs:proof.refs}
  }
  if(proof.kind!=='journal'||second.section!==2||!/^page 2(?: |$)/u.test(second.location)||
    second.passage!<=first.passage!)return fail()
  const a=printedJournal(first,1),b=printedJournal(second,2)
  if(!a||!b||a.journal.toLowerCase()!==b.journal.toLowerCase()||a.doi!==b.doi||
    a.date!==b.date||a.total!==b.total)return fail()
  return {value:a.journal,refs:proof.refs}
}
