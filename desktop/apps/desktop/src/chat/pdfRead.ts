import type {Attachment,PdfRead} from './kinds'

const readable=(text:string)=>/[^\s\u200b-\u200f\u202a-\u202e\ufeff]/u.test(text)

// A page witness is one-based, matches the exact extraction, and records
// only the bounded native OCR attempts. Older attachments omit this field.
export function validPdfRead(value:unknown,sections:string[]):PdfRead|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return
  const read=value as PdfRead
  if(Object.keys(read).sort().join()!=='attemptedPages,noTextPages,ocrPages')return
  const valid=(pages:number[])=>Array.isArray(pages)&&pages.every((n,i)=>
    Number.isInteger(n)&&n>0&&n<=sections.length&&(!i||n>pages[i-1]))
  if(!valid(read.ocrPages)||!valid(read.attemptedPages)||!valid(read.noTextPages)||read.attemptedPages.length>6||
    !read.ocrPages.every(n=>read.attemptedPages.includes(n)&&readable(sections[n-1]))||
    !read.attemptedPages.every(n=>read.ocrPages.includes(n)||read.noTextPages.includes(n)))return
  const empty=sections.flatMap((page,i)=>readable(page)?[]:[i+1])
  if(empty.length!==read.noTextPages.length||!empty.every((n,i)=>n===read.noTextPages[i]))return
  return read
}

export function pdfReadFor(file:Attachment|undefined){
  return file?.format==='pdf'&&file.pdfRead?validPdfRead(file.pdfRead,file.text.split('\f')):undefined
}
