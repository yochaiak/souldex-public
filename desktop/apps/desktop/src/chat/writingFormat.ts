import {unified} from 'unified'
import markdown from 'remark-parse'
import gfm from 'remark-gfm'
import math from 'remark-math'
import type {RootContent, PhrasingContent} from 'mdast'

type Style={bold?:boolean,italic?:boolean,code?:boolean}
type Run=Style & {text:string}
type Kind='heading'|'subheading'|'paragraph'|'bullet'|'number'|'quote'|'code'|'table'
type Block={kind:Kind,text:string,runs?:Run[],rows?:string[][]}

const parser=unified().use(markdown).use(gfm).use(math,{singleDollarTextMath:true})

// Common scientific notation stays editable in both file types. Preserve
// unsupported formula source verbatim instead of evaluating expressions.
const superscripts='⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻'
function formula(source:string){
  return source.replace(/\^\{([+-]?\d+)\}|\^([+-]?\d+)/g,(_,a,b)=>
    [...(a||b)].map(c=>superscripts['0123456789+-'.indexOf(c)]).join(''))
    .replace(/\\times\b/g,'×').replace(/\\cdot\b/g,'·')
}
const encoder=new TextEncoder()

// Convert the Markdown AST to text, never HTML. The renderers consume only
// this typed vocabulary. Links and images cannot trigger I/O during export.
function inline(nodes:PhrasingContent[],style:Style={}):Run[]{
  const result:Run[]=[]
  for(const node of nodes){
    if(node.type==='text')result.push({...style,text:node.value})
    else if(node.type==='inlineMath'){
      const value=formula(node.value)
      result.push({...style,text:value===node.value?'$'+node.value+'$':value})
    }
    else if(node.type==='inlineCode')result.push({...style,code:true,text:node.value})
    else if(node.type==='break')result.push({text:'\n'})
    else if(node.type==='image'||node.type==='imageReference')result.push({...style,text:node.alt??''})
    else if(node.type==='footnoteReference')result.push({text:'['+node.identifier+']'})
    else if(node.type==='html'||node.type==='delete')throw Error('writing_markup')
    else if('children' in node){
      const nested=inline(node.children,{...style,...(node.type==='strong'?{bold:true}:node.type==='emphasis'?{italic:true}:{})})
      result.push(...nested)
      if(node.type==='link'&&/^https?:\/\//i.test(node.url)&&node.url!==nested.map(r=>r.text).join(''))
        result.push({text:' ('+node.url+')'})
    }
  }
  return result
}

export function writingBlocks(body:string):Block[]{
  if(!body.trim()||encoder.encode(body).length>96*1024||/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u.test(body))throw Error('writing_text')
  const blocks:Block[]=[]
  function emit(nodes:RootContent[],as?:Kind){
    for(const node of nodes){
      if(node.type==='heading'||node.type==='paragraph'){
        const kind=as??(node.type==='heading'?(node.depth<=2?'heading':'subheading'):'paragraph')
        const runs=inline(node.children)
        const text=runs.map(run=>run.text).join('')
        if(text.trim())blocks.push({kind,text,...(runs.some(r=>r.bold||r.italic||r.code)?{runs}:{})})
      }else if(node.type==='blockquote')emit(node.children,'quote')
      else if(node.type==='math')blocks.push({kind:'paragraph',text:formula(node.value)})
      else if(node.type==='code')blocks.push({kind:'code',text:node.value})
      else if(node.type==='list'){
        for(const item of node.children){
          const at=blocks.length
          emit(item.children,node.ordered?'number':'bullet')
          if(typeof item.checked==='boolean'&&blocks[at]){
            const marker=item.checked?'[x] ':'[ ] '
            blocks[at].text=marker+blocks[at].text
            blocks[at].runs?.unshift({text:marker})
          }
        }
      }else if(node.type==='table'){
        const rows=node.children.map(row=>row.children.map(c=>inline(c.children).map(r=>r.text).join('')))
        const width=Math.max(...rows.map(r=>r.length))
        if(!width||width>12||rows.length>100)throw Error('writing_table')
        for(const row of rows)while(row.length<width)row.push('')
        blocks.push({kind:'table',text:'',rows})
      }else if(node.type==='footnoteDefinition')emit(node.children,'quote')
      else if(node.type==='html')throw Error('writing_markup')
    }
  }
  emit(parser.parse(body).children)
  if(!blocks.length||blocks.length>512||blocks.some(b=>encoder.encode(b.text).length>65536||(b.runs?.length??0)>512)||
    encoder.encode(JSON.stringify(blocks)).length>510*1024)throw Error('writing_limit')
  return blocks
}

// "Book club: a proposal" repeats the title "A proposal for a book club".
function repeats(line:string,title:string){
  const words=(text:string):string[]=>text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[],given=words(line),own=words(title)
  return line===title||own.length>2&&given.length<=own.length+4&&!/[.,:;!?]$/u.test(line)&&own.filter(word=>given.includes(word)).length>=own.length*.7
}

// A revised letter often starts with its greeting. It then keeps the title of
// the earlier version, which is not repeated if the text shows it differently.
export function splitDocument(raw:string,earlier?:string){
  const source=raw.trim().replace(/^\x60{3}(?:markdown|md)\s*\n([\s\S]+)\n\x60{3}$/i,'$1').trim()
  const first=source.match(/^#\s+([^\r\n]+)\r?\n+/)
  const plain=(line:string)=>line.replace(/^#+\s+/,'').replace(/\*\*|__|\x60/g,'').trim()
  if(!first&&!earlier)throw Error('writing_title')
  const title=first?plain(first[1]):earlier!
  const start=first?.[0]??source.match(/^[^\r\n]+/)?.[0]??''
  const body=(first||repeats(plain(start),title)?source.slice(start.length):source).trim()
  if(!title||title.length>180||/[\p{C}]/u.test(title)||!body)throw Error('writing_title')
  return {title,body,blocks:writingBlocks(body)}
}

// While it copies a text, the local model damages numbers: "-16:00" for "16:00",
// "$5 0" for "$50", and in a phone number "120-4567" for "123-4567". Put the
// number of the source back when the new one can only be a damaged copy.
const damagedNumber=/(?<![\d\p{L}.,:/)-])-\d+(?:[.,:/]\d+)*|(?<![\d.,:/-]|\d )\d+(?:[.,:/]\d+)*[ -]\d+(?:[.,:/]\d+)*(?![ .,:/-]?\d)|(?<!\d)\d{1,2}:\d-(?!\d)/gu
const numbers=/\d{1,2}:\d{1,2}(?=-+\d{1,2}:)|\d+(?:[.,:/-]+\d+)*/gu
// These were damaged in the earlier version already.
const broken=/^\d{1,2}:\d$|--|-\d-/u
// A discount in an invoice and a loss in a table are real negative numbers.
const negativeNumber=/\b(?:minus|negative|below|zero|loss|losses|drop\w*|fell|declin\w+|decreas\w+|freez\w+|discount\w*|rebate|refund\w*|credit\w*|off|debts?|owes?|deduct\w*|subtract\w*|return(?:ed|s)|paid|deposit)\b|מינוס|שלילי|מתחת|אפס|הפסד|ירידה|ירד|קפוא|הנח(?:ה|ת)|החזר|הוחזר|זיכוי|חוב|קיזוז|קזז|ניכוי|נכה|הפחת|פחית|שולמ?ה?(?!\p{L})|פיקדון|מקדמה/iu
// Nobody changes one digit of a phone number without saying so.
const phone=/^(?:\d{3}-)?\d{3}-\d{4}$|^0\d{1,2}-?(?:\d{7}|\d{3}-\d{4})$/u
function distance(a:string,b:string){
  let row=[...Array(b.length+1).keys()]
  for(const [i,x] of [...a].entries()){
    const next=[i+1]
    for(const [j,y] of [...b].entries())next.push(Math.min(row[j+1]+1,next[j]+1,row[j]+Number(x!==y)))
    row=next
  }
  return row[b.length]
}
/** `style` says that the request changes the wording only. Any other request may
 * change a number without naming it: "make it four lessons and correct the total". */
export function keepNumbers(text:string,source:string,request='',style=false){
  const beside=(s:string,from:number,to:number)=>[s.slice(0,from).match(/(\p{L}+|[$€£₪])[^\p{L}\p{N}\n]*$/u)?.[1].toLowerCase(),
    s.slice(to).match(/^[^\p{L}\p{N}\n]*(\p{L}+|[%°])/u)?.[1].toLowerCase()]
  const given=[source,request],forms=new Set(given.flatMap(s=>s.match(damagedNumber)??[]))
  const known=given.flatMap(s=>[...s.matchAll(numbers)].map(m=>({value:m[0],size:m[0].replace(/\D/gu,'').length,
    negative:/[-−–]\s*$/u.test(s.slice(0,m.index)),beside:beside(s,m.index,m.index+m[0].length)})))
  const reshaped=text.replace(damagedNumber,(found,index:number)=>{
    const sign=found.startsWith('-')
    // A dash can also begin a list item, or be what the person asked for.
    if(forms.has(found)||sign&&(/(?:^|\n)\s*$/u.test(text.slice(0,index))||negativeNumber.test(request)))return found
    // The extra character may also have replaced one digit.
    const form=new RegExp('^'+found.replace(/[.]/gu,'\\.').replace(/[ -]/u,found.endsWith('-')?'\\d':'\\d?')+'$','u')
    const [before,after]=beside(text,index,index+found.length),impossible=/[ -]0|:\d-/u.test(found)||sign&&found.includes(':')
    const values=known.filter(k=>form.test(k.value)&&!(sign&&k.negative)&&
      (impossible||k.beside[1]===after&&(after??before)!==undefined&&(style&&after!==undefined||k.beside[0]===before))).map(k=>k.value)
    const exact=found.replace(/[ -]/u,'')
    // "At -18:30" and "Room -214" are wrong for a new number as well. "16:00 -18:30" is a range.
    if(sign&&!/(?:\d|[ap]\.?m\.?)\s*$/iu.test(text.slice(0,index))&&(/^\d{1,2}:\d\d$/u.test(exact)||
      before!==undefined&&[...request.matchAll(numbers)].some(([value])=>value===exact)&&known.some(k=>!k.negative&&k.beside[0]===before)))return exact
    return values.includes(exact)?exact:(style||found.endsWith('-'))&&new Set(values).size===1?values[0]:found
  })
  // One wrong digit leaves a number that looks right. Its original is then
  // missing from the text. A short number must also stand beside the same word.
  if(!style&&/\d(?:[ ()-]*\d){6}|\b(?:phone|telephone|number|mobile|cell|fax|digit)\b|טלפון|נייד|מספר|ספרה|פקס/iu.test(request))return reshaped
  const missing=new Map<string,number>()
  for(const {value} of known)missing.set(value,(missing.get(value)??0)+1)
  for(const [value] of reshaped.matchAll(numbers))missing.set(value,(missing.get(value)??0)-1)
  return reshaped.replace(numbers,(found,index:number)=>{
    const halfTime=/^\d{1,2}:\d$/u.test(found)
    if(known.some(k=>k.value===found)||found.replace(/\D/gu,'').length<(style?3:6)&&!(style&&halfTime))return found
    const [before,after]=beside(reshaped,index,index+found.length)
    // "1:00 PM" may become "13:00".
    const sameTime=(value:string)=>/^\d{1,2}:\d\d$/u.test(value)&&value.slice(-3)===found.slice(-3)&&Math.abs(parseInt(value)-parseInt(found))===12
    const near=new Set(known.filter(k=>(missing.get(k.value)??0)>0&&k.size>2&&!broken.test(k.value)&&(style?!sameTime(k.value):phone.test(k.value))&&
      (distance(found,k.value)<=(k.size>5?2:1)||found.endsWith('-'+k.value))&&
      (k.size>5||halfTime||before!==undefined&&k.beside[0]===before||after!==undefined&&k.beside[1]===after)).map(k=>k.value))
    if(near.size!==1)return found
    const [value]=near
    missing.set(value,missing.get(value)!-1)
    return value
  })
}

// What the new text has in the place of a word that is gone.
function replacedWords(before:string,after:string){
  const split=(s:string)=>(s.match(/\d+(?:[.,:/-]\d+)*|\p{L}+(?:['’-]\p{L}+)*/gu)??[]).slice(0,2000)
  const a=split(before),b=split(after),left=new Set(b.map(word=>word.toLowerCase())),replaced=new Map<string,Set<string>>()
  // The longest common sequence of words. What differs between them was replaced.
  const common=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1))
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
    common[i][j]=a[i]===b[j]?common[i+1][j+1]+1:Math.max(common[i+1][j],common[i][j+1])
  for(let i=0,j=0;i<a.length&&j<b.length;i++,j++){
    const from=i,to=j
    while(i<a.length&&j<b.length&&a[i]!==b[j])if(common[i+1][j]>=common[i][j+1])i++;else j++
    if(i-from===j-to&&i-from<5)for(let k=from;k<i;k++)if(!left.has(a[k].toLowerCase()))
      replaced.set(a[k],(replaced.get(a[k])??new Set()).add(b[to+k-from]))
  }
  return replaced
}
// The earlier title stays, but not a detail that the change replaced: "Meeting
// on 12 January" cannot stand above a letter that now says 14 January.
export function titleAfter(title:string,before:string,after:string){
  for(const [old,[now,other]] of [...replacedWords(before,after)].map(([old,now])=>[old,[...now]] as const))if(!other)
    title=title.replace(new RegExp('(?<![\\p{L}\\p{N}])'+old.replace(/[.]/gu,'\\.')+'(?![\\p{L}\\p{N}])','giu'),found=>
      /^\p{Lu}/u.test(found)?now.replace(/^./u,first=>first.toUpperCase()):now)
  return title
}
// "Raise the rent to 4,500" can make the local model raise the deposit too. The
// reply names every new number that the request does not contain.
export function changedNumbers(before:string,after:string,request:string){
  const digits=(s:string)=>s.replace(/\D/gu,''),named=new Set((request.match(numbers)??[]).map(digits))
  return [...replacedWords(before,after)].flatMap(([old,words])=>[...words].filter(now=>digits(old)&&digits(now)&&!named.has(digits(now))).map(now=>[old,now])).slice(0,5)
}

// Sometimes the local model only reports that it is done, as in "The revised
// document is ready." That sentence is no replacement for the document.
const doneReport=/^(?:done|finished|all set)\b|\b(?:document|draft|version|file|letter|text|changes?|revision)\b.{0,60}\b(?:is|are|was|were|has been|have been)\b.{0,30}\b(?:ready|done|completed?|updated|revised|shortened|applied|made|changed|edited|rewritten|saved)\b|^(?:here is|here[’']s|this is) (?:the|your)\b.{0,60}\b(?:document|draft|version|file|letter|text)\b|^i(?:[’']ve| have)? (?:updated|revised|shortened|changed|edited|rewritten|rewrote|added|made)\b|(?:המסמך|הגרסה|הקובץ|המכתב|הטקסט|הטיוטה|השינוי|השינויים|העדכון).{0,60}(?:מוכן|מוכנה|מוכנים|עודכנה?|בוצעו?|קוצרה?|תוקנה?|שונתה|שונה)(?!\p{L})|^(?:הנה|להלן) .{0,40}(?:הגרסה|המסמך|הטקסט|המכתב)(?!\p{L})|^(?:עדכנתי|קיצרתי|שיניתי|תיקנתי|הוספתי|ערכתי)(?!\p{L})/iu
export const onlyReports=(body:string)=>body.length<=160&&!body.includes('\n')&&doneReport.test(body)

// When the request names a format, the local model likes to end the text with a
// note about the file: "The speech is ready to be shown in Word." Or it
// describes its own version. Neither belongs in the document.
const fileNote=/^[^\p{L}\p{N}]*(?:(?:this|the|your) (?:document|letter|speech|text|proposal|invitation|version|file|draft|sheet)\b (?:is ready|is formatted|has been (?:created|formatted|saved)|can be (?:converted|copied|pasted))\b[\s\S]{0,160}\b(?:word|pdf|docx|google docs)\b|(?:המסמך|הנאום|המכתב|ההזמנה|ההצעה|הטקסט|הקובץ|הגרסה|הדף)(?: הזה| הזו| הזאת)? (?:מוכן|מוכנה|נוצרה?|יוגדר|תוגדר|יי?ראה|תי?ראה|יוכנס|תוכנס|(?:ניתן|ניתנת) ל(?:הפוך|המיר|העביר|המרה|העברה))(?!\p{L})[\s\S]{0,160}(?:\b(?:word|pdf|docx|google docs)\b|(?<!\p{L})[בכל]?קובץ)|(?:this (?:version|revision)|הגרסה הזו)(?!\p{L})[\s\S]{0,400}(?:let me know|if you(?:[’']d| would) like|אם תרצ|אשמח ל))/iu
export function withoutFileNote(text:string){
  const parts=text.trimEnd().split(/\n{2,}/u),count=parts.length
  while(parts.length>2&&parts.at(-1)!.length<=500&&fileNote.test(parts.at(-1)!)){
    parts.pop()
    if(/^\s*[-*_]{3,}\s*$/u.test(parts.at(-1)!))parts.pop()
  }
  return parts.length<count?parts.join('\n\n'):text
}

// The local model may only write a quotation mark differently: ש\"ח for ש"ח.
const spelled=(text:string)=>text.replace(/\\(?=["'“”״׳])/gu,'').replace(/[^\S\n]+$/gmu,'').trim()
export const sameText=(before:string,after:string)=>spelled(before)===spelled(after)

/** The share of the different words of the earlier text that the new one still has. */
export function keptWords(before:string,after:string){
  const words=(text:string)=>new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])
  const now=words(after),earlier=[...words(before)]
  return earlier.filter(word=>now.has(word)).length/Math.max(1,earlier.length)
}

// Asked for a list of exceptions, the local model sometimes returns only that
// section and not the document. Put it in the place of the section with the same
// heading, and keep the lines of the old one that it does not cover. A text with
// new headings only becomes a section at the end. Anything else is not clear.
export function withSection(part:string,body:string){
  const heading=(line:string)=>line.match(/^#{1,6}\s+(\S.*?)\s*$|^\*\*([^*]+)\*\*:?\s*$/u)
  const name=(line:string)=>{const found=heading(line);return found?(found[1]??found[2]).replace(/[^\p{L}\p{N}]+/gu,' ').trim().toLowerCase():undefined}
  const words=(line:string):string[]=>line.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[]
  const [first,...added]=part.trim().split('\n'),lines=body.trimEnd().split('\n'),own=name(first)
  if(!own||!added.some(line=>line.trim())||!lines.some(heading))return
  const known=new Set(lines.map(name)),at=lines.findIndex(line=>name(line)===own),several=added.filter(heading)
  if(several.length&&(at>=0||several.some(line=>known.has(name(line)))))return
  const text=added.map(line=>heading(line)?'### '+(heading(line)![1]??heading(line)![2]):line).join('\n').trim()
  if(at<0)return [...lines,'','## '+(heading(first)![1]??heading(first)![2]).replace(/\*\*/gu,''),'',text].join('\n')
  const after=lines.findIndex((line,i)=>i>at&&heading(line)),end=after<0?lines.length:after,given=added.map(words)
  const kept=lines.slice(at+1,end).filter(line=>words(line).length&&!given.some(other=>words(line).filter(word=>other.includes(word)).length>=words(line).length/2))
  return [...lines.slice(0,at+1),'',text,...kept,...(end<lines.length?['',...lines.slice(end)]:[])].join('\n')
}

// The local model sometimes writes one line again and again, as in a packing
// list with nine equal rows. Keep it once. Lines to fill in, and lines that the
// person wrote more than once, stay.
export function withoutRepeatedLines(text:string,most:number,given=''){
  const plain=(line:string)=>line.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/u,'').trim()
  const lines=text.split('\n'),supplied=given.split('\n').map(plain),kept:string[]=[]
  let code=false
  for(let i=0;i<lines.length;){
    const line=plain(lines[i])
    if(line.startsWith('\x60\x60\x60'))code=!code
    let count=1,end=i+1
    // Five equal rows "Cleaning visit | 150 shekels" belong to an invoice, and the total counts them.
    const amount=most>2&&/\d/u.test(line)&&!/[.!?…]$/u.test(line)
    if(!code&&!amount&&line.replace(/\P{L}/gu,'').length>=8&&!/_{2}|\.{3}|…|:$|\|\s*\|/u.test(line)&&supplied.filter(own=>own===line).length<2)
      for(let next=end;next<lines.length;next++){
        if(!lines[next].trim())continue
        if(plain(lines[next])!==line)break
        count++;end=next+1
      }
    kept.push(...lines.slice(i,count<most?end:i+1))
    i=end
  }
  return kept.join('\n')
}

// A reply that should be one title: `# "Thank you, friends"`, `Title: Thank you`.
export function givenTitle(raw:string){
  const line=raw.split('\n').map(part=>part.trim()).find(Boolean)??''
  const title=line.replace(/^#+\s*/u,'').replace(/\*\*|__|\x60/gu,'').replace(/^(?:(?:new |suggested )?title|ה?כותרת(?: ה?חדשה)?)\s*:\s*/iu,'')
    .replace(/^.*(?:→|->)\s*/u,'').replace(/^["“”„״«']+|["“”״»']+\.?$/gu,'').trim()
  return title.length<=120&&!/[\p{C}]/u.test(title)&&!onlyReports(title)?title:''
}

// Check numbers at the same positions, including sign, decimals and units
// like percent. An unchanged bag of numbers would miss swapped columns.
export function sameTableValues(before:string,after:string){
  const data=(body:string)=>writingBlocks(body).flatMap(block=>block.rows?
    [block.rows.map(row=>row.map(cell=>cell.match(/[+−-]?\d+(?:[.,]\d+)*%?/g)??[]))]:[])
  const was=data(before)
  return was.length===0||JSON.stringify(was)===JSON.stringify(data(after))
}
