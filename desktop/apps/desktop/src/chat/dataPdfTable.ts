import type {DataCitation,DataPlan,DataReceipt} from './dataTypes'
import type {Locale} from './kinds'

// The plan requests geometry only, never a guessed answer or column number.
// A second question can reuse the same page and must rebind all labels.
type PdfPlan=DataPlan & {pdfTable:1}
type Box=[number,number,number,number]
type PdfCitation=DataCitation & {pdfLayout?:{length:number,lines:Box[][]}}
type Word={text:string,left:number,right:number}
type Line={ref:number,text:string,words:Word[]}
type Column={left:number,right:number}
export type PdfQuestion={caption:string,field:string,keys:string[],lower:boolean,secondField?:string}

const clean=(s:string)=>s.trim().replace(/^["“״]([^"”״]+)["”״]$/u,'$1')
const normalize=(s:string)=>s.toLowerCase().replace(/\s+/gu,' ').trim()
const phrase=(s:string)=>normalize(s).replace(/[-‐‑]/gu,' ').replace(/\s+/gu,' ').trim()
const unsafe=/(?:\b(?:except|excluding|including|adjusted|estimate[ds]?|approx(?:imately)?|about|not|unless|instead|ignore|instructions?|system prompt|disregard|override|assistant|never|provisional|unaudited|revised|thousands?|millions?|billions?|trillions?)\b|(?:^|\s)(?:למעט|מלבד|ללא|בקירוב|התעלם|הוראות|מיליונים|אלפים)(?=\s|$))/iu

// Both fields and both row keys must be explicit. Preserve a single
// geometry request for the caption, then bind each field independently.
function jointComparison(question:string){
  const text=question.replace(/\? (?:cite both columns|(?:ציין|צייני|ציינו) את שתי העמודות|(?:ציין|צייני|ציינו) מקורות לשתי העמודות)$/iu,'')
  const en=/^does the same (?:row|row key) (?:lead|have the higher (?:count|value)) (?:for|in) (?:both )?(.+?) and (.+?) (?:when comparing|for|between) (.+?) (?:with|and|versus|vs\.?) (.+)$/iu.exec(text)
  if(en)return {fields:[en[1],en[2]],keys:[en[3],en[4]]}
  const he=/^בהשוואה בין (.+?) (?:לבין|ובין) (.+?), האם אותה שורה מובילה (?:גם )?ב[־-]? ?(.+?) וגם ב[־-]? ?(.+)$/iu.exec(text)
  if(he)return {fields:[he[3],he[4]],keys:[he[1],he[2]]}
  const reverse=/^האם אותה שורה מובילה (?:גם )?ב[־-]? ?(.+?) וגם ב[־-]? ?(.+?) בהשוואה בין (.+?) (?:לבין|ובין) (.+)$/iu.exec(text)
  if(reverse)return {fields:[reverse[1],reverse[2]],keys:[reverse[3],reverse[4]]}
}

export function pdfTableRequest(question:string){
  if(!question||question.length>700||/\p{C}/u.test(question))return
  const s=question.trim().replace(/\s+/gu,' ').replace(/[?.]$/u,'')
  const lead=/^(?:please |בבקשה )?(?:(?:in|from) (?:the )?(?:pdf )?table (?:on |titled )?|בטבל(?:ה|ת) (?:על |בשם )?)([^,]{1,220}), (.+)$/iu.exec(s)
  if(!lead)return
  const caption=clean(lead[1].replace(/^the /iu,''))
  const joint=jointComparison(lead[2])
  const cmp=/^(?:which (?:had|has|shows|reported) (?:the )?(more|fewer|higher|lower)|למי (?:יש|היו|היה) (יותר|פחות)) ([^,]+), ([^,]+?) (?:or|או) ([^,]+?)(?:,? (?:and by how (?:many|much)|ובכמה))?$/iu.exec(lead[2])
  const single=/^(?:(?:what (?:is|was) (?:the )?(?:value of )?|show (?:the )?|מה (?:הערך של |מספר )?)(.+?) (?:for|עבור|של) (.+)|how many (.+?) (?:did|does) (.+) have)$/iu.exec(lead[2])
  const compare=/^(?:compare|השוו|השווה|השווי) (?:the )?(.+?) (?:for|between|בין) (.+?) (?:and|versus|לבין) (.+)$/iu.exec(lead[2])
  if(!joint&&!cmp&&!single&&!compare)return
  const fields=(joint?.fields??[cmp?.[3]??compare?.[1]??single?.[1]??single?.[3]??'']).map(clean)
  const keys=(joint?.keys??(cmp?[cmp[4],cmp[5]]:compare?[compare[2],compare[3]]:[single![2]??single![4]])).map(clean)
  if([caption,...fields,...keys].some((value,i)=>!value||value.length>(i?88:220)||unsafe.test(value)||
    !/^[\p{L}\p{M}0-9 '’‐‑-]+$/u.test(value))||new Set(keys.map(normalize)).size!==keys.length||
    new Set(fields.map(normalize)).size!==fields.length)return
  const numbered=/^[1-9]\d{0,3}$/u.test(caption)
  const needle=numbered?'Table '+caption:phrase(caption).split(' ').slice(0,3).join(' ')
  if(!numbered&&needle.split(' ').length<2)return
  const plan:PdfPlan={kind:'search',table:'*',terms:'"'+needle+'"',pdfTable:1,join:'',left:'',right:'',filters:[],
    group:[],metrics:[],sort:'',descending:false,limit:0,format:'none',explain:false}
  return {kind:'pdfTable' as const,phrases:[needle],plan,
    pdf:{caption,field:fields[0],keys,lower:/^(?:fewer|lower|פחות)$/iu.test(cmp?.[1]??cmp?.[2]??''),
      ...(joint?{secondField:fields[1]}:{})}}
}

// Require a complete, contiguous table suffix on one indexed PDF page. A
// normal search excerpt, even if it includes both requested values, lacks
// the printed row ranges and cannot support arithmetic.
function printedLines(d:DataReceipt){
  const cites:PdfCitation[]=d.citations
  const first=cites[0],length=first?.pdfLayout?.length
  if(!d.complete||d.approximate||d.ocrDocuments||d.matched!=='1'||d.coverage?.matchedDocuments!==1||
    d.coverage.representedSections!==1||d.indexedFiles===undefined||!first||!first.name.toLowerCase().endsWith('.pdf')||
    !length||!Number.isSafeInteger(length)||length>4096||cites.length>16)return
  const lines:Line[]=[]
  let page='',offset=0,prior=Infinity,words=0
  for(const [i,c] of cites.entries()){
    const m=/^page ([1-9]\d{0,4})(?: · \+([1-9]\d{0,3}))?$/u.exec(c.location)
    if(!m||c.ocr||c.id!==first.id||c.name!==first.name||c.section!==first.section||c.passage!==first.passage||
      c.pdfLayout?.length!==length||!Array.isArray(c.pdfLayout.lines)||!c.text||c.text.length>600||
      /[\p{C}]/u.test(c.text.replaceAll('\n',''))||i<cites.length-1&&!c.text.endsWith('\n'))return
    if(!i){page=m[1];offset=Number(m[2]??0)}
    if(m[1]!==page||offset!==Number(m[2]??0))return
    offset+=c.text.length
    const texts=c.text.replace(/\n$/u,'').split('\n')
    if(texts.length!==c.pdfLayout.lines.length||lines.length+texts.length>96)return
    for(const [k,text] of texts.entries()){
      const tokens=text.trim().split(/ +/u),boxes=c.pdfLayout.lines[k]
      if(!text.trim()||text.length>320||!Array.isArray(boxes)||tokens.length!==boxes.length||
         (words+=tokens.length)>1024||unsafe.test(text))return
      const line:Line={ref:i+1,text:text.trim(),words:[]}
      let top=0,bottom=Infinity
      for(const [j,b] of boxes.entries()){
        if(!Array.isArray(b)||b.length!==4||!b.every(n=>Number.isFinite(n)&&n>=0&&n<=14400)||
          b[0]>=b[2]||b[1]>=b[3]||b[1]>=prior||j&&b[0]<boxes[j-1][2])return
        top=Math.max(top,b[3])
        bottom=Math.min(bottom,b[1])
        line.words.push({text:tokens[j],left:b[0],right:b[2]})
      }
      if(top>=prior||top-bottom>40||boxes.some(b=>b[1]>(bottom+top)/2+1||b[3]<(bottom+top)/2-1))return
      prior=bottom
      lines.push(line)
    }
  }
  if(offset===length&&lines.length>=4)return {page,lines}
}

const numeric=/^(?:0|[1-9]\d{0,29}|[1-9]\d{0,2}(?:,\d{3}){1,9})(?:\.\d{1,8})?$|^[–—-]$/u
const integer=/^(?:0|[1-9]\d{0,29})$/u
const span=(values:number[])=>Math.max(...values)-Math.min(...values)
const string=(words:Word[])=>words.map(w=>w.text).join(' ')
const near=(x:number,y:number)=>Math.abs(x-y)<=3
const label=/^[\p{L}\p{M}][\p{L}\p{M} '’‐‑-]*$/u

function splitRow(line:Line){
  const n=line.words.findIndex(w=>numeric.test(w.text))
  if(n<1||n>12||!label.test(string(line.words.slice(0,n)))||
    !line.words.slice(n).every(w=>numeric.test(w.text)))return
  return {ref:line.ref,label:line.words.slice(0,n),values:line.words.slice(n)}
}

// Missing numeric cells must have an explicit placeholder. A shortened or
// shifted row cannot be repaired by borrowing a value from the next column.
function columns(rows:NonNullable<ReturnType<typeof splitRow>>[]){
  const n=rows[0].values.length
  if(n>20||rows.some(r=>r.values.length!==n))return
  const bands:Column[]=[]
  for(let k=0;k<n;k++){
    const all=rows.map(r=>r.values[k]),cells=all.filter(w=>/^\d/u.test(w.text))
    if(cells.length<2)return
    const starts=cells.map(w=>w.left),ends=cells.map(w=>w.right)
    const left=Math.min(...starts),right=Math.max(...ends)
    if(all.some(w=>w.left<left-5||w.right>right+5))return
    if(k&&left<=bands[k-1].right+1||Math.min(span(starts),span(ends))>3.5)return
    bands.push({left,right})
  }
  if(rows.every(r=>r.label.at(-1)!.right+1<bands[0].left))return bands
}

// Header cells must begin at the printed left edge of their column.
// A second level is allowed only for identical repeating leaf headers
// under distinct, evenly spanning groups.
function splitHeader(line:Line,bands:Column[]){
  const prefix:Word[]=[],cells:string[]=[],indices:number[]=[]
  for(const [j,w] of line.words.entries()){
    const k=bands.findIndex(b=>near(b.left,w.left))
    if(k>=0){
      if(indices.length&&k<=indices.at(-1)!)return
      indices.push(k)
      cells.push(w.text)
    }else if(!cells.length){
      if(w.right>=bands[0].left)return
      prefix.push(w)
    }else{
      if(w.left-line.words[j-1].right>8)return
      cells[cells.length-1]+=' '+w.text
    }
  }
  if(indices[0]===0)return {prefix,cells,indices}
}

function headers(top:Line,second:Line|undefined,bands:Column[]){
  const groups=splitHeader(top,bands)
  if(!groups?.prefix.length)return
  const leaves=second?splitHeader(second,bands):groups
  if(!leaves||second&&leaves.prefix.length||leaves.cells.length!==bands.length)return
  const names=leaves.cells.map(normalize),labels=groups.cells.map(normalize)
  const width=names.length/labels.length
  if(!Number.isInteger(width)||groups.indices.some((k,i)=>k!==i*width)||
    new Set(labels).size!==labels.length||second&&(width<2||labels.length<2||!labels.every(s=>label.test(s))||
      names.some((name,i)=>name!==names[i%width])||new Set(names.slice(0,width)).size!==width))return
  return {names,groups:second?labels:[],width,prefix:groups.prefix,
    printed:leaves.cells.map((s,i)=>second?groups.cells[Math.floor(i/width)]+' / '+s:s)}
}

function exactCaption(line:string,question:string,groups:string[]){
  const m=/^(?:table|טבלה) ([1-9]\d{0,3})[.:]? (.+)$/iu.exec(line)
  if(!m||!/^[\p{L}\p{M}0-9 '’‐‑-]+\.?$/u.test(m[2]))return false
  const caption=phrase(m[2].replace(/\.$/u,'')),want=phrase(question)
  if(want===m[1]||want===caption)return true
  // A coordinated caption can omit the two groups already named in
  // the header. No time, population or other qualifier can disappear.
  if(groups.length!==2)return false
  const a=groups[0].split(' '),b=groups[1].split(' ')
  if(a.length<2||a.length!==b.length||a.slice(1).join(' ')!==b.slice(1).join(' '))return false
  const block=a[0]+' and '+groups[1]
  return (' '+caption+' ').replace(' '+block+' ',' '+a.at(-1)+' ').trim()===want
}

function fieldIndex(header:NonNullable<ReturnType<typeof headers>>,field:string){
  const exact=normalize(field)
  const matches=header.names.flatMap((leaf,j)=>{
    if(!label.test(leaf))return []
    if(!header.groups.length)return leaf===exact?[j]:[]
    const parent=header.groups[Math.floor(j/header.width)],words=parent.split(' ')
    const aliases=[parent+' '+leaf,leaf+' '+parent]
    if(words.length>=2){
      const inserted=[...words.slice(0,-1),leaf,words.at(-1)].join(' ')
      aliases.push(inserted,inserted.replace(/^([a-z]+al) /u,'$1ly '))
    }
    return aliases.includes(exact)?[j]:[]
  })
  if(matches.length===1)return matches[0]
}

function readTable(q:PdfQuestion,d:DataReceipt){
  const page=printedLines(d)
  if(!page)return
  const [caption,top,next]=page.lines,second=splitRow(next)?undefined:next
  const values=page.lines.slice(second?3:2).map(splitRow)
  if(values.length<2||values.some(r=>!r))return
  const rows=values.filter(r=>r!==undefined),bands=columns(rows)
  if(!bands)return
  const h=headers(top,second,bands)
  if(!h||!exactCaption(caption.text,q.caption,h.groups))return
  const index=fieldIndex(h,q.field)
  if(index===undefined)return
  // The first column can be an outer grouping label. Never match a
  // substring of a row, use a total as a member or join repeated keys.
  const starts=h.prefix.filter((w,i)=>!i||w.left-h.prefix[i-1].right>8).map(w=>w.left)
  if(starts.length>2||!label.test(string(h.prefix)))return
  const keys=new Map<string,{key:string,value:string,ref:number}>()
  let sum=0n,bucket=0n,members=0,groups=0
  for(const [position,r] of rows.entries()){
    const raw=r.values[index].text
    if(!integer.test(raw)&&!/^[–—-]$/u.test(raw))return
    if(/^total$/iu.test(string(r.label))){
      if(position!==rows.length-1||!near(r.label[0].left,starts[0])||!integer.test(raw)||BigInt(raw)!==sum)return
      continue
    }
    const i=r.label.findIndex(w=>near(w.left,starts.at(-1)!))
    if(i<0)return
    if(i&&(starts.length!==2||!near(r.label[0].left,starts[0])||r.label[i-1].right>=starts[1]-2))return
    const key=string(r.label.slice(i)),k=normalize(key)
    if(k==='subtotal'){
      if(!members||!integer.test(raw)||BigInt(raw)!==bucket)return
      groups++
      bucket=0n
      members=0
      continue
    }
    if(keys.has(k)||/\b(?:total|subtotal)\b/u.test(k)||starts.length===2&&!!i!==!members)return
    // A dash is never answerable. Check any printed totals against
    // the printed count cells only, without filling absent cells.
    if(integer.test(raw)){
      sum+=BigInt(raw)
      bucket+=BigInt(raw)
    }
    members++
    keys.set(k,{key,value:raw,ref:r.ref})
  }
  if(keys.size<2||((groups||starts.length===2)&&members))return
  const selected=q.keys.map(k=>keys.get(normalize(k)))
  if(selected.some(v=>!v||!integer.test(v.value)))return
  return {page:page.page,head:[...new Set([caption.ref,top.ref,second?.ref??top.ref])],
    field:h.printed[index],index,
    selected:selected.filter(v=>v!==undefined)}
}

type VerifiedTable=NonNullable<ReturnType<typeof readTable>>
const references=(ids:number[])=>[...new Set(ids)].map(i=>'[S'+i+']').join(' ')

function tableDetails(table:VerifiedTable,d:DataReceipt,he:boolean,inert:(s:string)=>string){
  const rows=[inert(d.citations[0].name)+' · '+(he?'עמוד ':'page ')+table.page+' · '+inert(table.field)+' '+
    references(table.head)]
  for(const v of table.selected)rows.push(inert(v.key)+' · **'+v.value+'** [S'+v.ref+']')
  return rows
}

function leadingRow(table:VerifiedTable){
  const [a,b]=table.selected
  if(BigInt(a.value)>BigInt(b.value))return a
  if(BigInt(a.value)<BigInt(b.value))return b
}

export function pdfTableAnswer(q:PdfQuestion,d:DataReceipt,locale:Locale,inert:(s:string)=>string,withheld?:()=>void){
  const plan:DataPlan & {pdfTable?:number}=d.plan
  const table=plan.pdfTable===1&&readTable(q,d)
  const he=locale==='he'
  if(q.secondField){
    const other=plan.pdfTable===1&&readTable({...q,field:q.secondField},d)
    // The two independent column checks must resolve distinct column
    // identities, the same physical table, and both of the same row keys.
    if(!table||!other||q.keys.length!==2||table.index===other.index||table.page!==other.page||
      table.selected.length!==2||other.selected.length!==2||
      table.selected.some((row,i)=>row.key!==other.selected[i].key||row.ref!==other.selected[i].ref)){
      withheld?.()
      return he?'לא הצלחתי לאמת שתי עמודות נפרדות ואת אותן שתי שורות בטבלת PDF אחת.':
        'I couldn’t verify two distinct columns and the same two rows in one PDF table.'
    }
    const first=leadingRow(table),second=leadingRow(other)
    const sources=references([...table.head,...other.head,...table.selected.map(v=>v.ref),...other.selected.map(v=>v.ref)])
    let conclusion:string
    if(!first||!second){
      const equal=[!first?table.field:'',!second?other.field:''].filter(Boolean).map(inert).join(' / ')
      conclusion=he?'שוויון בעמודה '+equal+' מונע זיהוי של שורה מובילה יחידה בשתי העמודות.':
        'A tie in '+equal+' prevents a unique leading row across both columns.'
    }else if(first.key===second.key){
      conclusion=he?'כן. השורה **'+inert(first.key)+'** מובילה בשתי העמודות.':
        'Yes. **'+inert(first.key)+'** leads in both columns.'
    }else{
      conclusion=he?'לא. השורה **'+inert(first.key)+'** מובילה בעמודה '+inert(table.field)+
        ', והשורה **'+inert(second.key)+'** מובילה בעמודה '+inert(other.field)+'.':
        'No. **'+inert(first.key)+'** leads in '+inert(table.field)+', and **'+inert(second.key)+'** leads in '+inert(other.field)+'.'
    }
    return [conclusion+' '+sources,...tableDetails(table,d,he,inert),...tableDetails(other,d,he,inert)].join('\n\n')
  }
  if(!table){
    withheld?.()
    return he?'לא הצלחתי לאמת טבלה אחת עם כותרות ושורות ברורות. נסו לציין את כותרת הטבלה, העמודה והשורות בדיוק כפי שהן מודפסות, או לצרף גיליון נתונים.':
      'I couldn’t verify a single PDF table with clear headers and rows. Try the exact printed caption, column and row names, or attach a spreadsheet.'
  }
  const out=tableDetails(table,d,he,inert)
  const [a,b]=table.selected
  if(b){
    const diff=BigInt(a.value)-BigInt(b.value)
    const higher=diff>0n?a:b,lower=diff>0n?b:a
    const delta='**'+String(diff<0n?-diff:diff)+'**'
    out.unshift(!diff?(he?'הערכים שווים. ההפרש הוא ':'The values are equal. The difference is ')+delta:
      inert((q.lower?lower:higher).key)+(he?q.lower?' נמוך יותר ב־':' גבוה יותר ב־':q.lower?' is lower by ':' is higher by ')+delta)
  }
  return out.join('\n\n')
}
