import {extractedText} from './files'
import type {Locale,Writing} from './kinds'
import {spreadsheetCellText,validPptxBodyEnds} from './officeImport'
import {studio} from './tools'

export type OfficeSource={sections:string[],pptxBodyEnds?:(number|null)[]}

// Older saved Office artifacts do not identify which writer created them.
// Only confirmed new generated files can use the generated-layout preview.
export function usesSourceOfficePreview(doc:Writing){
  return doc.format==='docx'?doc.officePreview==='exact':(doc.format==='xlsx'||doc.format==='pptx')&&doc.officePreview!=='generated'
}

export async function readOfficeSource(doc:Writing):Promise<OfficeSource>{
  const {id,owner,hash,bytes,name,format}=doc
  if((format!=='xlsx'&&format!=='pptx'&&format!=='docx')||!(/^[0-9a-f]{32}$/iu.test(id))||
    !(/^[0-9a-f]{32}$/iu.test(owner))||!(/^[0-9a-f]{64}$/u.test(hash))||
    !Number.isSafeInteger(bytes)||bytes<=0||bytes>12*1024*1024||typeof name!=='string'||!name.endsWith('.'+format))
    throw Error('writing_office_saved')
  const result=await studio<{sections:string[],bytes:number,pptxBodyEnds?:unknown}>({
    op:'read_saved_office',id:owner,version:id,hash,format}).catch(error=>{
      if((error instanceof Error?error.message:error)==='studio_office_source')throw Error('writing_office_saved')
      throw error
    })
  extractedText(result,bytes,format)
  const pptxBodyEnds=format==='pptx'?validPptxBodyEnds(result.pptxBodyEnds,result.sections):undefined
  if(result.pptxBodyEnds!==undefined&&!pptxBodyEnds)throw Error('studio_read_invalid')
  return {sections:result.sections,pptxBodyEnds}
}

export type SourceCell={address:string,value:string,calculated:boolean}

// The native spreadsheet reader emits original addresses, with formula
// results flagged by '*'. Its cell values escape embedded row separators.
export function sourceWorksheet(section:string){
  const [name,...lines]=section.split('\n')
  if(!name||!lines.length)return
  const cells:SourceCell[]=[]
  const seen=new Set<string>()
  for(const line of lines){
    for(const entry of line.split('\t')){
      const match=/^([A-Z]{1,3}[1-9]\d{0,6})(\*)?: ([^\t\r\n]*)$/u.exec(entry)
      if(!match||seen.has(match[1]))return
      const [,address,star,raw]=match
      seen.add(address)
      cells.push({address,value:spreadsheetCellText(raw),calculated:!!star})
    }
  }
  return {name,cells}
}

export function sourceSectionLabel(format:Writing['format'],section:string,index:number,locale:Locale){
  const he=locale==='he'
  const kind=format==='xlsx'?(he?'גיליון':'Worksheet'):format==='docx'?(he?'פסקה':'Paragraph'):(he?'שקופית':'Slide')
  const name=format==='xlsx'&&section.includes('\n')?section.split('\n',1)[0]:''
  return kind+' '+(index+1)+(name?' · '+name:'')
}

export const noOfficeSourceText=(locale:Locale)=>locale==='he'?
  'אין תוכן גלוי שניתן לחלץ במיקום זה.':'No visible content was extracted at this position.'

export const officeSourceNote=(format:Writing['format'],locale:Locale)=>format==='docx'?
  (locale==='he'?'טקסט מתוך מסמך וורד שאומת. פתחו את הקובץ לעריכה.':'Text from the verified Word document. Open the file to edit it.'):
  format==='xlsx'?
  (locale==='he'?'תאים גלויים מהקובץ שאומת. ערכים המסומנים בכוכבית הם תוצאות נוסחאות שמורות, שעשויות להיות חסרות או לא עדכניות. פתחו את החוברת ב־Excel לפריסת המקור ולחישוב מחדש.':
    'Visible cells from the verified file. Asterisks identify saved formula results, which may be missing or outdated. Open the workbook in Excel for the original layout and recalculation.'):
  (locale==='he'?'טקסט גלוי מהקובץ שאומת, לפי סדר השקופיות המקורי. פתחו את המצגת כדי לראות את העיצוב והמדיה.':
    'Visible text from the verified file in original slide order. Open the presentation to inspect its layout and media.')

export function officeSourceText(format:Writing['format'],source:OfficeSource,locale:Locale){
  if(format==='docx')return source.sections.join('\n\n')
  return [officeSourceNote(format,locale),...source.sections.map((section,index)=>{
    const text=format==='xlsx'&&section.includes('\n')?section.slice(section.indexOf('\n')+1):section
    return sourceSectionLabel(format,section,index,locale)+'\n'+(text||noOfficeSourceText(locale))
  })].join('\n\n')
}
