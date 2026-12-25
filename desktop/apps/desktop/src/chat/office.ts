import type {Attachment} from './kinds'
import {commonForms} from './hebrewForms.ts'

export type OfficeFormat='xlsx'|'pptx'
const sheet=/\b(?:xlsx|spreadsheets?|excel|workbook)\b|גילי?ון(?: אלקטרוני)?|אקסל/iu
const deck=/\b(?:pptx?|power[ -]?point|presentation|slide ?deck|slides|keynote)\b|מצגת|שקופיות/iu
const deliver=/\b(?:write|export|save|convert|create|turn|make|produce|prepare|generate|build|give me|i (?:need|want)|put|design|as (?:a |an )?|please)\b|הכן|תכין|הכנ[הת]|ת?בנה|ת?צור|תיצור|ת?כתוב|שמור|תשמור|המר|תמיר|ייצא|תייצא|הפוך|תהפוך|רוצה|צריך|תייצר/iu

export function officeIntent(raw:string){
  const text=commonForms(raw.normalize().trim().replace(/\S+\.(?:xlsx|pptx)\b/giu,'file'))
  if(/^(?:how |what |why |which |when |explain |discuss |tell me |איך |מה |למה |הסבר |תסביר )/iu.test(text))return
  if(!deliver.test(text)&&!directOffice(text))return
  if(/\b(?:app|website|library|script|component|api|generator|parser|plugin|editor)\b|אתר|אפליקצ|ספריית|סקריפט|מחולל|עורך /iu.test(text))return
  return officeFormat(text)
}
export function officeFormat(text:string):OfficeFormat|undefined{
  const a=text.search(sheet),b=text.search(deck)
  if(a<0&&b<0)return
  return a>b?'xlsx':'pptx'
}
export function directOffice(raw:string){
  const text=commonForms(raw)
  return /^(?:please )?(?:(?:save|export|convert|turn|give me|make) )?(?:(?:it|this|the (?:draft|answer|document)) )?(?:(?:as|into|to) )?(?:a |an )?(?:pptx|powerpoint|presentation|slides|slide deck|spreadsheet|excel|xlsx)(?: file| workbook)?[.! ]*$/iu.test(text.trim())||
    /^(?:בבקשה )?(?:(?:שמור|תשמור|ייצא|תייצא|המר|תמיר|תהפוך|הפוך)(?: לי)? )?(?:את (?:זה|המסמך|התשובה) )?[בלכ]?[־-]?(?:מצגת|אקסל|גילי?ון|pptx|xlsx|excel|powerpoint)[.! ]*$/iu.test(text.trim())
}

// Parse a single bounded table losslessly before the language model can
// alter numbers. A formula-like field remains literal text in the renderer.
export function csvDraft(files:Attachment[]){
  if(files.length!==1||!/[.](?:csv|tsv)$/i.test(files[0].name))return
  const file=files[0],sep=/[.]tsv$/i.test(file.name)?'\t':','
  const raw=file.text.replace(/^\ufeff/u,'').replace(/\r\n?/gu,'\n').replace(/\n+$/u,'')
  const rows:string[][]=[]
  let row:string[]=[],quoted=false,closed=false,value=''
  for(let i=0;i<=raw.length;i++){
    const ch=raw[i]??'\n'
    if(quoted){
      if(ch==='"'&&raw[i+1]==='"'){value+='"';i++}
      else if(ch==='"'){quoted=false;closed=true}
      else if(ch==='\n')throw Error('writing_table')
      else value+=ch
    }else if(ch===sep||ch==='\n'){
      row.push(value);value='';closed=false
      if(row.length>12)throw Error('writing_table')
      if(ch==='\n'){
        if(rows.length>=100||rows.length&&row.length!==rows[0].length)throw Error('writing_table')
        rows.push(row);row=[]
      }
    }else if(ch==='"'&&!value&&!closed)quoted=true
    else if(closed||ch==='"')throw Error('writing_table')
    else value+=ch
  }
  if(!rows.length||quoted)throw Error('writing_table')
  const line=(cells:string[])=>'| '+cells.map(c=>c.replace(/[^\p{L}\p{N}\p{M} ]/gu,a=>'&#'+a.codePointAt(0)+';')
    .replace(/^ +| +$/gu,s=>'&#32;'.repeat(s.length))).join(' | ')+' |'
  const body=[line(rows[0]),'|'+rows[0].map(()=>'---').join('|')+'|',...rows.slice(1).map(line)].join('\n')
  return {title:file.name.replace(/\.[^.]+$/u,'').slice(0,90)||'Data',body}
}
