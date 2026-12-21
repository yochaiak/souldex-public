// An explicit named day in the article's own reference can disambiguate
// a numeric Published field. It cannot establish a publication on its own.
import type {DataCitation} from './dataTypes'

type Row={cite:DataCitation,ref:string}
type Stamp={year:string,month?:number,day?:number}
const mark=/^\nArticle DOI: [^\n]+\n(?:How to cite this article|Cite this article(?: as)?):?\n/iu
const id=/^Article DOI: (10\.\d{4,9}\/[\w./-]+)$/iu
const record=/^([\p{L}\p{M} .,’'-]{2,160}) \((\p{L}{3,9} \d{1,2}, [12]\d{3}|\d{1,2} \p{L}{3,9} [12]\d{3})\) (.+)[.?!] ([\p{L}\p{M} &'’-]{2,100}) [1-9]\d{0,4}\([1-9]\d{0,3}\): (?:e\d{1,14}|\d+[-–]\d+)\. DOI:? (10\.\d{4,9}\/[\w./-]+)$/iu

export function citationFooter(c:DataCitation){
  return /^page 1 · \+[1-9]\d*$/u.test(c.location)&&mark.test(c.text)
}

export function citationDay(rows:Row[],title:string,release:Row,heading:Row,
  canonical:(s:string)=>string,calendar:(s:string)=>Stamp|undefined){
  const matches=rows.filter(r=>citationFooter(r.cite))
  if(matches.length!==1||title.trim().split(' ').length<3)return
  const [{cite,ref}]=matches
  if(cite.ocr||cite.stamp||cite.editorial||cite.bibliography||cite.headingMatch||
    Array.from(cite.text).length>=600||cite.section!==1||!cite.passage)return
  const start=Number(cite.location.split('+')[1])
  if(!Number.isSafeInteger(start)||!/^Published:? \d{1,2}([-/.])\d{1,2}\1[12]\d{3}$/imu.test(release.cite.text))return
  for(const {cite:c} of [release,heading]){
    if(!/^page 1(?: · \+\d+)?$/u.test(c.location)||c.id!==cite.id||c.name!==cite.name||
       c.section!==1||!c.passage||c.passage>cite.passage||c.headingMatch||
       Number(c.location.split('+')[1]??0)>=start)return
  }
  const lines=cite.text.trimEnd().split('\n')
  const doi=id.exec(lines[1])?.[1].toLowerCase()
  const body=record.exec(lines.slice(3).join(' '))
  if(!doi||!body||body[5].toLowerCase()!==doi||canonical(body[3])!==title||
     /^(?:original|correction|retraction|erratum|references|related)\b/iu.test(body[1]))return
  const date=calendar(body[2])
  if(!date?.month||!date.day)return
  for(const {cite:c} of rows){
    if(c.id!==cite.id||c.ocr)return
    for(const entry of c.text.matchAll(/\b10\.\d{4,9}\/[-a-z0-9._;():/]+/giu))
      if(entry[0].toLowerCase().replace(/\.$/u,'')!==doi)return
  }
  return {...date,ref}
}
