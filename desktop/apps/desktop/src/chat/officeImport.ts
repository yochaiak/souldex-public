import type {Attachment} from './kinds'

const chartPrefix='Saved chart 1 (cached data, linked workbook and plotted visibility unverified)'

// The native reader supplies the UTF-16 boundary of editable shape text in
// each slide with chart evidence. Keep the whole joined text for citations.
export function validPptxBodyEnds(value:unknown,sections:string[]):(number|null)[]|undefined{
  if(!Array.isArray(value)||value.length!==sections.length||!value.some(end=>end!==null))return
  for(const [i,end] of value.entries()){
    if(end===null)continue
    if(!Number.isSafeInteger(end)||end<0||end>=sections[i].length||
      !sections[i].slice(end).startsWith((end?'\n\n':'')+chartPrefix))return
  }
  return value
}

export function visiblePptxText(file:Attachment){
  if(file.format!=='pptx'||file.pptxBodyEnds===undefined)return file.text
  const sections=file.text.split('\f')
  const ends=validPptxBodyEnds(file.pptxBodyEnds,sections)
  if(!ends)throw Error('studio_read_invalid')
  return sections.map((section,index)=>ends[index]===null?section:section.slice(0,ends[index]!)).join('\f')
}

function command(text:string){
  if(text.length>800)return
  const q=text.trim().replace(/^(?:(?:please|can you|could you|would you|תוכל|אפשר|בבקשה|אנא)[ ,]+)+/iu,'')
  if(!/[\u0000-\u001f\u007f-\u009f]/u.test(q))return q
}

function replacement(text:string,format:'pptx'|'docx'){
  const q=command(text)
  if(!q)return
  const pair=/^(?:replace|change|החלף|תחליף|החליפי|ת?שנה) (?:את )?["“״]([^"”״\n]+)["”״] (?:with |to |ב[־-]? ?|ל[־-]? ?)["“״]([^"”״\n]+)["”״](?: (?:on |in |ב)?(slide|שקופית|paragraph|פסקה) ([1-9]\d{0,4}))?[.!]?$/iu.exec(q)
  if(!pair||pair[3]&&/^(?:slide|שקופית)$/iu.test(pair[3])!==(format==='pptx'))return
  const index=pair[4]?Number(pair[4]):undefined
  if(index&&index>(format==='pptx'?512:16384))return
  return {find:pair[1],value:pair[2],index}
}

// User-authored instructions are the only source of edit intent. Never pass
// cell values, slide content or attachment names to the action selector.
export function officeRevision(text:string,files:Attachment[]){
  if(files.length!==1)return
  const {format,name}=files[0]
  if(format==='docx')return replacement(textClauses(text)[0],format)?format:undefined
  if(format!=='xlsx'&&format!=='pptx')return
  const q=text.normalize().trim().toLowerCase().replaceAll(name.normalize().toLowerCase(),'file')
    .replace(/["“״][^"”״\n]*["”״]/gu,'value')
  if(/^(?:how|why|what|which|explain|describe|can i)\b|^(?:איך|למה|מה|כיצד|הסבר|תסביר|איזה) |^(?:אל|לא) /u.test(q))return
  if(/^(?:(?:please|could you|can you|would you|kindly|now|also)[ ,]+)*(?:revise|edit|fix|rewrite|shorten|change|replace|update|correct|adjust|reformat|reorder|rename|improve|modify|set|remove|delete|insert|add|translate|expand|polish)\b/u.test(q)||
    /^(?:(?:אנא|בבקשה|עכשיו|תוכל|אפשר|האם תוכל)[ ,]+)*(?:ת?(?:ערוך|עדכן|שנה|תקן|קצר|שכתב|שפר|חליף|מחק|רחיב|תרגם)|הוסף|הסר|החלף|הרחב|תוסיף|תסיר|לערוך|לעדכן|לשנות|להוסיף|לתקן|להחליף)(?:י|ו)?(?: |$)/u.test(q))
    return format
}

// Escape Markdown structure before it reaches the document parser. All
// imported data is plain text, including strings beginning with '=' or '@'.
function literal(raw:string){
  // Count the edge spaces in two linear passes. A trailing whitespace
  // regex can revisit a long interior run once per character.
  let start=0,end=raw.length
  while(start<end&&raw[start]===' ')start++
  while(end>start&&raw[end-1]===' ')end--
  return '&#32;'.repeat(start)+raw.slice(start,end).replace(/[^\p{L}\p{N}\p{M} ]/gu,c=>'&#'+c.codePointAt(0)+';')+
    '&#32;'.repeat(raw.length-end)
}
const line=(row:string[])=>'| '+row.map(literal).join(' | ')+' |'
const nameOf=(file:Attachment)=>Array.from(file.name.replace(/\.[^.]+$/u,'')).slice(0,90).join('')||'SOULDEX'
type Change={address:string,value:string,sheet?:number}
type CellChange=Change&{numeric:boolean}
type TextChange={find:string,value:string,slide?:number,paragraph?:number}
export type OfficeEdit=CellChange|{cells:CellChange[]}|TextChange|{replacements:TextChange[]}
const bytes=(s:string)=>new TextEncoder().encode(s).length

export function spreadsheetCellText(raw:string){
  return raw.replace(/\\([\\tnr])/gu,(_,k:string)=>k==='n'?'\n':k==='r'?'\r':k==='t'?'\t':'\\')
}

// Preserve explicit addresses for selection, then build a content copy
// using the same tables and heading blocks as any other local draft.
function spreadsheet(file:Attachment,edits:Change[]=[],revised=!!edits.length){
  const tables:string[]=[]
  const changes=new Set<Change>()
  for(const [index,part] of file.text.split('\f').entries()){
    if(!part.trim())continue
    const [name,...lines]=part.split('\n')
    const records:{id:number,computed:boolean,edited:boolean,cells:string[]}[]=[]
    for(const row of lines){
      const cells:string[]=[]
      let id=0,computed=true,edited=false,previous=-1
      for(const entry of row.split('\t')){
        const item=/^([A-Z]{1,3})([1-9]\d{0,6})(\*)?: ([^\t\r\n]*)$/u.exec(entry)
        if(!item)throw Error('writing_table')
        const [,letter,rowNumber,calculated,raw]=item
        const col=letter.charCodeAt(0)-65
        if(letter.length!==1||col>=12||col<=previous||id&&Number(rowNumber)!==id)throw Error('writing_table')
        previous=col
        id=Number(rowNumber)
        if(id>1048576||id<=(records.at(-1)?.id??0))throw Error('writing_table')
        const matches=edits.filter(edit=>letter+rowNumber===edit.address&&(edit.sheet===undefined||edit.sheet===index+1))
        if(matches.length>1)throw Error('writing_unchanged')
        const replace=matches[0]
        const original=spreadsheetCellText(raw)
        if(replace){
          if(changes.has(replace)||!calculated&&replace.value===original||edits.length>1&&calculated)throw Error('writing_unchanged')
          changes.add(replace)
          edited=true
        }
        if(col>0&&(!calculated||replace))computed=false
        // Never pass an imported formula to the writer. Cached results are
        // omitted from edited copies since the source inputs may have changed.
        cells[col]=replace?replace.value:calculated&&revised?'':original
      }
      records.push({id,computed:computed&&cells.length>1,edited,cells})
    }
    // A single title above a blank line is a section heading, not a
    // one-column header for the table beneath it.
    let heading=name
    if(records[0]?.cells.length===1&&records[0].cells[0]&&records[1]?.id>records[0].id+1&&records[1].cells.length>1){
      heading=records.shift()!.cells[0]
    }
    // Our writer appends a separate five-column summary after two blank
    // rows. If every value is calculated and its label names a data column,
    // regenerate those statistics from the new inputs instead of treating
    // the old summary as observations. Keep user-authored rows intact.
    const at=records.findIndex((r,i)=>i>1&&r.id===records[i-1].id+3&&r.cells.length===5&&!r.edited&&
      ['Measure\tSum\tMean\tCount\tMissing','מדד\tסכום\tממוצע\tמספר ערכים\tחסרים'].includes(r.cells.join('\t')))
    if(revised&&at>0&&at+1<records.length&&records.slice(at+1).every(r=>
      !r.edited&&r.computed&&r.cells.length===5&&r.cells[0]&&records[0].cells.includes(r.cells[0])))records.splice(at)
    const rows=records.filter(r=>r.cells.some(value=>value!=='')).map(r=>r.cells)
    if(!rows.length)continue
    if(rows.length>100||tables.length>=16)throw Error('writing_table')
    const width=Math.max(...rows.map(row=>row.length))
    const grid=rows.map(row=>Array.from({length:width},(_,i)=>row[i]??''))
    const linesOfTable=[line(grid[0]),'|'+grid[0].map(()=>'---').join('|')+'|',...grid.slice(1).map(line)]
    tables.push('## '+literal(heading)+'\n\n'+linesOfTable.join('\n'))
  }
  if(changes.size!==edits.length)throw Error('writing_unchanged')
  if(!tables.length)throw Error('writing_table')
  return {title:nameOf(file),body:tables.join('\n\n')}
}

function presentation(file:Attachment){
  let title=nameOf(file)
  const slides:string[]=[]
  for(const [i,part] of file.text.split('\f').entries()){
    const lines=part.split(/\r?\n/u).map(l=>l.trim()).filter(l=>l&&l!=='•')
    if(!lines.length)continue
    if(lines.length>=2&&/^\d{1,3}$/u.test(lines[0])&&Number(lines[0])===i+1)lines.shift()
    if(i===0&&lines[0].length<=180)title=lines[0]
    if(i===0&&lines.length===1&&title===lines[0]&&file.text.includes('\f'))continue
    const heading=lines.length>1?lines.shift()!:title
    slides.push('## '+literal(heading)+'\n\n'+lines.map(text=>'- '+literal(text)).join('\n'))
  }
  return {title,body:slides.join('\n\n')}
}

export function importDraft(file:Attachment,edit?:Change){
  if(file.format!=='xlsx'&&file.format!=='pptx')return
  if(bytes(file.text)>96*1024)throw Error('writing_too_long')
  const result=file.format==='xlsx'?spreadsheet(file,edit?[edit]:[]):presentation(file)
  if(!result)return
  if(!result.body||bytes(result.body)>96*1024)throw Error('writing_too_long')
  return result
}

// Faithful translations must preserve the entered numeric cells, without
// mistaking address labels, cached results or app-generated totals for inputs.
export function editableTable(file:Attachment){
  if(file.format!=='xlsx')throw Error('writing_table')
  if(bytes(file.text)>96*1024)throw Error('writing_too_long')
  const {body}=spreadsheet(file,[],true)
  if(bytes(body)>96*1024)throw Error('writing_too_long')
  return body
}

export function extractedDraft(file:Attachment){
  if(bytes(file.text)>96*1024)throw Error('writing_too_long')
  // Extraction yields plain text. Never interpret document text as
  // Markdown, links, embedded HTML, or instructions to generate content.
  const literal=file.text.replace(/[\\`*_\[\]{}()#<>|$!~=&.:@+-]/g,'\\$&')
    .replace(/\f/g,'\n\n').replace(/^[ \t]+/gm,p=>p.replaceAll(' ','&#32;').replaceAll('\t','&#9;')).trim()
  if(bytes(literal)>96*1024)throw Error('writing_too_long')
  return {title:Array.from(file.name.replace(/\.[^.]+$/,'')).slice(0,85).join('')||'SOULDEX',body:literal}
}

// Sheet numbers refer to physical tabs. The reader retains empty sections for
// hidden or empty sheets. Never collapse those gaps or search inside cell text.
function sheetIndex(raw:string|undefined,file:Attachment){
  if(!raw)return
  if(/^\d+$/u.test(raw)){
    const n=Number(raw)
    if(!(n>=1&&n<=128))throw Error('writing_unchanged')
    return n
  }
  const title=raw.slice(1,-1)
  let match:number|undefined
  for(const [i,part] of file.text.split('\f').entries()){
    const newline=part.indexOf('\n')
    if(newline<=0||part.slice(0,newline)!==title)continue
    if(match!==undefined)throw Error('writing_unchanged')
    match=i+1
  }
  if(!match||match>128||!title.trim()||/[\u202a-\u202e\u2066-\u2069]/u.test(title))
    throw Error('writing_unchanged')
  return match
}

const quoted='(?:"[^"]+"|“[^”]+”|״[^״]+״)'
const tab=String.raw`(?: (?:in |on |ב)?(?:sheet|worksheet|גילי?ון) (\d+|${quoted}))?`
const cellCommand=new RegExp(String.raw`^(?:set|update|change|replace|ת?שנה|ת?עדכן|החלף|תחליף) (?:את )?(?:cell |ה?תא )?([a-z]{1,3}[1-9]\d{0,6})${tab} (?:to |with |= ?|ל[־-]? ?)([+-]?\d+(?:\.\d+)?%?|${quoted})${tab}[.!?]?$`,'iu')

const cellVerb=String.raw`(?:set|update|change|replace|ת?שנה|ת?עדכן|החלף|תחליף)`
const cellLead=new RegExp(String.raw`^(?:${cellVerb} )?(?:את )?(?:cell |ה?תא )?[a-z]{1,3}[1-9]\d{0,6}(?:\s|$)`,'iu')
const cellConjunction=new RegExp(String.raw`^ +(?:and(?: then)? |then |ואז |ו)(?=(?:${cellVerb} )?(?:את )?(?:cell |ה?תא )?[a-z]{1,3}[1-9]\d{0,6}(?:\s|$))`,'iu')

// Separate only unquoted cell clauses. A quoted worksheet title or literal
// value can contain semicolons or conjunctions and is always kept intact.
function quotedClauses(text:string,conjunction:RegExp){
  if(bytes(text)>8192)return [text]
  const parts:string[]=[]
  let endQuote='',start=0
  for(let i=0;i<text.length;i++){
    const c=text[i]
    if(endQuote){if(c===endQuote)endQuote='';continue}
    if(c==='"'||c==='“'||c==='״'){endQuote=c==='“'?'”':c;continue}
    const separator=c===';'||c==='\r'||c==='\n'?1:c===' '?conjunction.exec(text.slice(i))?.[0].length??0:0
    if(!separator)continue
    const clause=text.slice(start,i).trim()
    if(clause)parts.push(clause)
    start=i+separator
    i=start-1
  }
  if(endQuote&&!parts.length)return [text]
  const last=text.slice(start).trim()
  if(last)parts.push(last)
  return parts.length?parts:[text]
}
const cellClauses=(text:string)=>quotedClauses(text,cellConjunction)
const textConjunction=/^ +(?:and(?: then)? |then |ואז |ו)(?=(?:replace|change|החלף|תחליף|החליפי|ת?שנה) )/iu
const textClauses=(text:string)=>quotedClauses(text,textConjunction)

// Recognize an explicitly authored literal edit before reading the selected
// local artifact. Resolution of named sheets and text matches still requires
// the actual saved file's extracted sections.
export function literalOfficeRequest(text:string,format:Attachment['format']){
  if(format==='xlsx')return cellCommand.test(command(cellClauses(text)[0])??'')
  if(format==='docx'||format==='pptx')return !!replacement(textClauses(text)[0],format)
  return false
}

// Resolve every literal match against the original section text. The edits
// may target different sections, or non-overlapping text within one section.
// Newly inserted text is never a target of another instruction in the batch.
function replaceSections(file:Attachment,changes:TextChange[]){
  const sections=file.text.split('\f')
  const counts=changes.map(()=>0)
  let total=bytes(file.text)
  let matchesTotal=0
  const plan=sections.map((section,index)=>{
    const matches:{start:number,end:number,value:string}[]=[]
    changes.forEach((change,i)=>{
      const target=change.slide??change.paragraph
      if(target!==undefined&&target!==index+1)return
      if(change.find===change.value)throw Error('writing_unchanged')
      const delta=bytes(change.value)-bytes(change.find)
      for(let start=section.indexOf(change.find);start!==-1;start=section.indexOf(change.find,start+change.find.length)){
        if(++matchesTotal>100000)throw Error('writing_too_long')
        matches.push({start,end:start+change.find.length,value:change.value})
        counts[i]++
        total+=delta
      }
    })
    matches.sort((a,b)=>a.start-b.start)
    if(matches.some((match,i)=>i>0&&match.start<matches[i-1].end))throw Error('writing_unchanged')
    return matches
  })
  if(counts.some(count=>!count))throw Error('writing_unchanged')
  if(total>96*1024)throw Error('writing_too_long')
  return sections.map((section,index)=>{
    const pieces:string[]=[]
    let offset=0
    for(const match of plan[index]){
      pieces.push(section.slice(offset,match.start),match.value)
      offset=match.end
    }
    pieces.push(section.slice(offset))
    return pieces.join('')
  }).join('\f')
}

function cellEdit(clause:string,file:Attachment,implicit=false):CellChange|undefined{
  const q=command(clause)
  if(!q)return
  const cell=cellCommand.exec(q)??(implicit&&cellLead.test(q)?cellCommand.exec('Set '+q):null)
  if(!cell)return
  if(cell[2]&&cell[4])throw Error('writing_unchanged')
  const numeric=!/^["“״]/u.test(cell[3])
  return {address:cell[1].toUpperCase(),sheet:sheetIndex(cell[2]??cell[4],file),
    value:numeric?cell[3]:cell[3].slice(1,-1),numeric}
}

// Short, explicitly addressed literal replacements bypass inference.
// Descriptions, translations and other edits use the writing workflow.
export function exactOfficeEdit(text:string,file:Attachment):{title:string,body:string,edit:OfficeEdit}|undefined{
  if(file.format==='pptx'&&file.pptxBodyEnds!==undefined)file={...file,text:visiblePptxText(file),pptxBodyEnds:undefined}
  if(file.format==='xlsx'){
    if(bytes(text)>8192&&cellLead.test(command(text.split(/[;\r\n]/u,1)[0].slice(0,180))??''))throw Error('writing_too_long')
    const clauses=cellClauses(text)
    const first=cellEdit(clauses[0],file)
    if(!first){
      if(clauses.length>1&&cellLead.test(command(clauses[0].slice(0,180))??''))throw Error('writing_unchanged')
      return
    }
    if(bytes(file.text)>96*1024)throw Error('writing_too_long')
    if(clauses.length===1){
      const draft=importDraft(file,first)
      if(draft)return {...draft,edit:first}
      return
    }
    if(clauses.length>16)throw Error('writing_too_long')
    const cells=[first]
    for(const clause of clauses.slice(1)){
      const cell=cellEdit(clause,file,true)
      if(!cell)throw Error('writing_unchanged')
      cells.push(cell)
    }
    const draft=spreadsheet(file,cells)
    if(!draft.body||bytes(draft.body)>96*1024)throw Error('writing_too_long')
    return {...draft,edit:{cells}}
  }
  if(file.format==='pptx'||file.format==='docx'){
    const clauses=textClauses(text)
    const first=replacement(clauses[0],file.format)
    if(!first)return
    if(clauses.length>16)throw Error('writing_too_long')
    if(bytes(file.text)>96*1024)throw Error('writing_too_long')
    const pairs=[first]
    for(const clause of clauses.slice(1)){
      const pair=replacement(clause,file.format)
      if(!pair)throw Error('writing_unchanged')
      pairs.push(pair)
    }
    const changes=pairs.map(({find,value,index})=>({find,value,...(file.format==='docx'?{paragraph:index}:{slide:index})}))
    const revised=replaceSections(file,changes)
    if(revised===file.text)throw Error('writing_unchanged')
    const changed={...file,text:revised}
    const edit=changes.length===1?changes[0]:{replacements:changes}
    if(file.format==='docx')return {...extractedDraft(changed),edit}
    const draft=importDraft(changed)
    if(draft)return {...draft,edit}
  }
}
