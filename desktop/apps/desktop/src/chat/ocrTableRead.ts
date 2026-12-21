import type {Attachment,OcrTableRead,PdfRead} from './kinds'
import {pdfReadFor} from './pdfRead'

const size=(value:string)=>new TextEncoder().encode(value).length
const invalid=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u

export function validTableRows(rows:unknown):rows is string[][]{
  if(!Array.isArray(rows)||rows.length<2||rows.length>60||!Array.isArray(rows[0]))return false
  const width=rows[0].length
  if(width<2||width>12||width*rows.length>400)return false
  let bytes=0
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==width)return false
    for(const cell of row){
      if(typeof cell!=='string'||invalid.test(cell)||size(cell)>1024)return false
      bytes+=size(cell)
      if(bytes>32*1024)return false
    }
  }
  return true
}

export function validOcrTableRead(value:unknown,pdf:PdfRead|undefined):OcrTableRead|undefined{
  if(!pdf||!Array.isArray(pdf.ocrPages)||!value||typeof value!=='object'||Array.isArray(value))return
  const read=value as OcrTableRead
  if(Object.keys(read).sort().join()!=='attemptedPages,limited,tables'||typeof read.limited!=='boolean'||
    !Array.isArray(read.attemptedPages)||(!read.attemptedPages.length&&!read.limited)||read.attemptedPages.length>3||
    !read.attemptedPages.every((page,i)=>Number.isInteger(page)&&pdf.ocrPages.includes(page)&&(!i||page>read.attemptedPages[i-1]))||
    !Array.isArray(read.tables)||read.tables.length>3)return
  let remaining=768*1024
  for(const table of read.tables){
    if(!table||Object.keys(table).sort().join()!=='bounds,page,preview,rows'||!read.attemptedPages.includes(table.page)||
      !validTableRows(table.rows)||!Array.isArray(table.bounds)||table.bounds.length!==4||
      !table.bounds.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1)||
      table.bounds[2]<=0||table.bounds[3]<=0||table.bounds[0]+table.bounds[2]>1.000001||table.bounds[1]+table.bounds[3]>1.000001||
      typeof table.preview!=='string'||!table.preview.startsWith('/9j/')||table.preview.length>256*1024||
      table.preview.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/u.test(table.preview))return
    remaining-=table.preview.length
    if(remaining<0)return
  }
  return read
}

export function ocrTableReadFor(file:Attachment|undefined){
  return file?.format==='pdf'?validOcrTableRead(file.ocrTableRead,pdfReadFor(file)):undefined
}

// Preserve literal cells, including long integers and leading zeroes. Quote
// commas and line breaks and neutralize a formula-like non-numeric prefix.
export const formulaLike=(cell:string)=>/^\s*[=+\-@]/u.test(cell)&&!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(cell)
export function reviewedTableCsv(rows:unknown){
  if(!validTableRows(rows))return
  return rows.map(row=>row.map(cell=>{
    const text=formulaLike(cell)?"'"+cell:cell
    return '"'+text.replaceAll('"','""')+'"'
  }).join(',')).join('\r\n')
}
