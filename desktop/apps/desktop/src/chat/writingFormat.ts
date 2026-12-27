import {wantsShorter} from './requestWords.ts'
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
// document is ready." or "המסמך נשמר כ-PDF." That sentence is no replacement for the document.
const madeFile=/\b(?:document|draft|version|file|letter|text|message)\b.{0,60}\b(?:is|are|was|were|has been|have been)\b.{0,30}\b(?:created|generated|converted|exported|produced)\b.{0,40}\b(?:pdf|word|docx)\b|(?:המסמך|הגרסה|הקובץ|המכתב|הטקסט|ההודעה|הטיוטה).{0,60}(?:נשמרה?|נוצרה?|הופקה?|הומרה?|יוצאה?)(?!\p{L}).{0,40}(?:pdf|word|docx|וורד|קובץ)/iu
const doneReport=/^(?:done|finished|all set)\b|\b(?:document|draft|version|file|letter|text|changes?|revision)\b.{0,60}\b(?:is|are|was|were|has been|have been)\b.{0,30}\b(?:ready|done|completed?|updated|revised|shortened|applied|made|changed|edited|rewritten|saved)\b|^(?:here is|here[’']s|this is) (?:the|your)\b.{0,60}\b(?:document|draft|version|file|letter|text)\b|^i(?:[’']ve| have)? (?:updated|revised|shortened|changed|edited|rewritten|rewrote|added|made)\b|(?:המסמך|הגרסה|הקובץ|המכתב|הטקסט|הטיוטה|השינוי|השינויים|העדכון).{0,60}(?:מוכן|מוכנה|מוכנים|עודכנה?|בוצעו?|קוצרה?|תוקנה?|שונתה|שונה)(?!\p{L})|^(?:הנה|להלן) .{0,40}(?:הגרסה|המסמך|הטקסט|המכתב)(?!\p{L})|^(?:עדכנתי|קיצרתי|שיניתי|תיקנתי|הוספתי|ערכתי)(?!\p{L})/iu
export const onlyReports=(body:string)=>body.length<=160&&!body.includes('\n')&&(doneReport.test(body)||madeFile.test(body))

/** What SOULDEX itself says about a document. After "I like it." and "Save the
 * letter as a PDF." the small model copied "I haven’t changed the document. Tell me
 * what to change in it" from the conversation, once as "haven-’t", and the PDF held only this. */
export const ownSentence=(text:string)=>/^\s*(?:Write [“"]Save [^”"\n]{1,60}[”"] I then make the file|כתבו ["״]שמרו [^"״\n]{1,60}["״], ואכין את הקובץ|I have(?: not|n\P{L}{0,3}t) changed the document|Restored version \d|(?:Good\. )?The document stays as it is|לא שיניתי את המסמך|חזרתי לגרסה \d|(?:מצוין\. )?המסמך נשאר כמו שהוא)/iu.test(text)
/** A paragraph of an answer that only reports on the document. The chat answered "I like it." with "The letter has
 * been saved as a Word document and is now stored in your local workspace. You can access it from your project
 * folder.", and the model repeated that too when it was asked for a PDF. */
export const onlyOfDocument=(part:string)=>ownSentence(part)||part.length<=400&&!part.trim().includes('\n')&&onlyReports(part.trim().split(/(?<=[.!?])\s/u)[0])
/** Also "I did not change anything, because I cannot tell which place you mean". The model may see that question, but it is no letter. */
export const noLetter=(line:string)=>onlyReports(line)||ownSentence(line)||/^\s*(?:I did(?: not|n\P{L}{0,3}t) change anything|לא שיניתי כלום)[,.]/iu.test(line)

// When the request names a format, the local model likes to end the text with a
// note about the file: "The speech is ready to be shown in Word." Or it
// describes its own version. Neither belongs in the document.
const fileNote=/^[^\p{L}\p{N}]*(?:(?:please )?note[\s*_]*:[\s*_]*|(?:הערה|לתשומת לב(?:ך|כם))[\s*_]*:[\s*_]*)?(?:(?:this|the|your) (?:document|letter|speech|text|proposal|invitation|version|file|draft|sheet|message|notice|offer)\b (?:is ready|is formatted|is intended|has been (?:written|prepared|created|generated|formatted|saved)|can be (?:converted|copied|pasted))\b[\s\S]{0,160}\b(?:word|pdf|docx|google docs)\b|(?:המסמך|הנאום|המכתב|ההזמנה|ההצעה|הטקסט|הקובץ|הגרסה|הדף|ההודעה)(?: ה?זה| ה?זו| ה?זאת)? (?:מוכן|מוכנה|נוצרה?|נשמרה?|יוגדר|תוגדר|יי?ראה|תי?ראה|יוכנס|תוכנס|(?:ניתן|ניתנת) ל(?:הפוך|המיר|העביר|המרה|העברה))(?!\p{L})[\s\S]{0,160}(?:\b(?:word|pdf|docx|google docs)\b|(?<!\p{L})[בכל]?קובץ)|(?:this (?:version|revision)|הגרסה הזו)(?!\p{L})[\s\S]{0,400}(?:let me know|if you(?:[’']d| would) like|אם תרצ|אשמח ל))/iu
function withoutLastParts(text:string,drop:(part:string,above:string)=>boolean){
  const parts=text.trimEnd().split(/\n{2,}/u),count=parts.length
  while(parts.length>2&&parts.at(-1)!.length<=500&&drop(parts.at(-1)!,parts.at(-2)!)){
    parts.pop()
    if(/^\s*[-*_]{3,}\s*$/u.test(parts.at(-1)!))parts.pop()
  }
  return parts.length<count?parts.join('\n\n'):text
}
// "Note: This letter is intended for official communication and should be delivered via email."
// "This invitation is intended for adults only" and "The document is ready for collection" stay.
const useNote=/^[^\p{L}\p{N}]*(?:(?:please )?note\s*:\s*(?:this|the|your) (?:document|letter|message|text|e-?mail|invitation|notice|offer|speech) (?:is (?:ready|intended|formatted) (?:to be (?:saved|sent|delivered|printed|copied|exported|used)|for (?:(?:official|formal|professional|written) (?:communication|correspondence|records?|submission|delivery)|delivery|sending|printing|saving|export|download))|(?:should|can|may) be (?:saved|delivered|sent|printed|copied))\b|(?:הערה|לתשומת לב(?:ך|כם))\s*:\s*(?:המסמך|המכתב|ההודעה|הטקסט|ההזמנה|ההצעה)(?: ה?זה| ה?זו| ה?זאת)? (?:(?:מוכ(?:ן|נה)|מיועדת?) ל(?:שליחה|הדפסה|שמירה|הצגה|הורדה|העתקה|תיעוד|תקשורת רשמית|שימוש רשמי)|(?:ניתן|אפשר) ל(?:שלוח|הדפיס|העתיק|שמור))(?!\p{L}))(?![\s\S]*(?:\d|\bonly\b|(?<!\p{L})(?:בלבד|רק)(?!\p{L})))/iu
// Only a change that adds something about the file itself may end with such a sentence. "Shorten it and save it as a Word document" may not.
const saving=/\b(?:save|export|download|convert|create|make|send|give|turn|need|want)\b[^.!?\n]{0,40}?\b(?:as|to|into|in)\b (?:an? )?(?:new )?(?:word|pdf|docx)\b(?: (?:file|document|format|version))?|(?<!\p{L})(?:ו?ת?שמ(?:ו?ר|ר[יו])|ו?ת?ייצא[יו]?|ו?ת?מיר[יו]?|ו?המר|ו?ת?(?:הפוך|הפכ[יו])|ו?ת?(?:כין|כינ[יו])|ו?ת?(?:שלח|שלח[יו])|ו?תנ?[ןיו]?)(?!\p{L})[^.!?\n]{0,40}?(?<!\p{L})[כבל][־-]? ?(?:(?:קובץ|מסמך|פורמט) ?)?(?:word|pdf|docx|וורד)(?!\p{L})|(?<!\p{L})ו?ת?שמ(?:ו?ר|ר[יו])(?!\p{L})[^.!?\n]{0,40}?(?<!\p{L})כ(?:קובץ|מסמך)(?!\p{L})/giu
const adding=/\b(?:add|write|mention|say|state|include|note)\b|וסי?[פף]|(?<!מ)כתו?ב|ציי?[ןנ]|זכי?ר/iu
const aboutFile=(request:string)=>adding.test(request)&&/\b(?:word|pdf|docx|file)\b|קובץ|מסמך|וורד/iu.test(request.replace(saving,' '))
/** `request` is given for a change of a text. */
export const withoutFileNote=(text:string,request='')=>aboutFile(request)?text:withoutLastParts(text,part=>fileNote.test(part)||useNote.test(part))
// Under the letter it explained why it did not do what was asked: "Note: The
// request to change the price does not apply to this letter."
const requestNote=/^[^\p{L}\p{N}]*(?:(?:please )?note\b|הערה(?!\p{L})|שימו לב(?!\p{L}))[\s\S]*?(?:\b(?:the|your|this) request\b|\b(?:the|this) (?:letter|document|text|message) (?:is|was) (?:written|phrased|worded)\b|(?<!\p{L})(?:הבקשה|בקשתך)(?!\p{L})|(?:המכתב|המסמך|הטקסט) (?:מנוסח|נוסח|נכתב|כתוב)(?!\p{L}))[\s\S]{0,160}?(?:\bnot\b|n[’']t\b|(?<!\p{L})ו?(?:לא|אינו|אינה|אין)(?!\p{L}))/iu
export const withoutRequestNote=(text:string,before:string)=>withoutLastParts(text,part=>requestNote.test(part)&&!before.includes(part.trim()))

// The local model may also refuse, and that is no document either. After "Save
// the letter as a PDF" it wrote "I cannot save files or generate PDFs directly."
const refusal=/^[^\p{L}\p{N}]*(?:(?:(?:i am|i[’']m) (?:very |so |really )?sorry|sorry|unfortunately|i apologi[sz]e)[,.]?\s+(?:but )?)?i(?: can(?:not|[’']t| not)| will not| won[’']t| am (?:unable|not able) to|[’']m (?:unable|not able) to| (?:do not|don[’']t) have the (?:capability|ability|option|functionality|tools?) to) (?:directly )?(?:assist|help|support|fulfil+|comply|create|generate|write|provide|produce|draft|suggest|recommend|do (?:this|that)|make (?:this|that)|(?:save|export|convert|modify|process|edit|access)\b[^.\n]{0,60}\b(?:files?|pdfs?|docx))\b|^[^\p{L}\p{N}]*(?:(?:אני )?מצטערת?[,.]?\s+(?:אבל |אך )?|לצערי,?\s+)?(?:אני )?(?:לא (?:יכולה?|אוכל|ניתן)|אינ?ני יכולה?|איני יכולה?|אין באפשרותי|אין לי (?:את )?ה?(?:אפשרות|יכולת|כלים)|אסור לי) (?:לייצר|לעזור|לסייע|לספק|ליצור|לכתוב|להציע|לבצע|למלא|להעניק|להמליץ|לתמוך|להכין|(?:לתרום|להפיק|לשתף)(?=[^.\n]{0,40}(?:תוכן|הודע|טקסט|כתיב))|(?:לשמור|לייצא|להמיר|להפיק)(?=[^.\n]{0,60}(?:קובץ|קבצים|קובצי|pdf)))(?!\p{L})/iu
const declines=/can[’']?t|cannot|can not|won[’']?t|will not|unable|not able|(?:not|n[’']?t) have the (?:capability|ability|option|functionality|tools?)|refus|declin|reject|sorry|apolog|(?<!\p{L})(?:לא (?:יכולה?|יכולים|אוכל|נוכל|ניתן)|מצטער|[א-ת]{0,2}(?:סירוב|סרב|התנצל)|ש?אין (?:ל[א-ת"'-]+ (?:את )?ה?(?:אפשרות|יכולת|כלים)|ב?אפשרות))/iu
// "To save the letter as a PDF, copy the text into Word" is no version of the letter either.
// There are many ways to ask for a file, so it is enough that the request names one.
const namesFile=/\b(?:pdfs?|docx|word|files?)\b|(?<!\p{L})[והבלכמ]{0,2}(?:קובץ|קבצים|קובצי|וורד)(?!\p{L})/iu
// "I would like to file a complaint" and "not a word from you" are no talk about files.
const talksOfFiles=/\b(?:pdfs?|docx|word (?:documents?|files?|processors?|format)|files?(?! (?:an?|the|this|my|our|for|suit|charges|complaints?)\b))\b|(?<!\p{L})[ושהבלכמ]{0,3}(?:קובץ|קבצים|קובצי|וורד)(?!\p{L})/iu
const speaksOfFiles=(text:string)=>talksOfFiles.test(text)||/\bWord\b/u.test(text)
// Only a file was asked for, so most of the letter cannot be missing, also when the letter itself speaks of a file.
const namesSize=/\b(?:versions?|lines?|sentences?|summar\p{L}*|only|just|half|words|paragraphs?|points?)\b|גרסה|שור(?:ה|ות)|משפט|סיכו?ם|תמצי?ת|(?<!\p{L})רק(?!\p{L})|חצי|מילים|פסק(?:ה|ת|אות)/iu
const explainsSaving=(text:string,request:string,before:string)=>namesFile.test(request)&&!aboutFile(request)&&speaksOfFiles(text)&&
  (keptWords(before,text)<.34&&(!speaksOfFiles(before)||otherText(before,text))||text.length<before.length*.4&&!wantsShorter(request)&&!namesSize.test(request))
// The larger model says it and then writes the whole letter, so the PDF began with "I do not have the capability to
// generate PDFs. You can copy the text." Above a letter that nobody wants to refuse anything with, this is not part of it.
const cannotSave=/\b(?:can(?:not|[’']t| not)|unable|not able|do(?:es)? not have|don[’']t have|not (?:possible|supported)|you (?:can|could|may|need to)(?: then| simply)? (?:copy|paste|save)|copy (?:it|this|and (?:paste|save)))\b|(?<!\p{L})(?:אין לי|אין באפשרותי|לא (?:יכולה?|אוכל|ניתן|אפשר)|אינ?ני|להעתיק|תעתיקי?|העתיקו?)(?!\p{L})/iu
const saves=/\b(?:save|export|download)\b|(?<!\p{L})(?:לשמור|לייצא|להוריד|להורדה)(?!\p{L})/iu
export function withoutSavingTalk(text:string,request:string,before:string){
  const first=before.split('\n').find(line=>line.trim())?.trim()??'',from=/^\s*#\s[^\n]*\n\s*/u.exec(text)?.[0].length??0
  const title=from?0:/^#\s+\S/mu.exec(text)?.index??0,at=title||(first.length>3?text.indexOf('\n'+first,Math.max(0,from-1))+1:0),talk=text.slice(from,at).trim()
  return talk&&namesFile.test(request)&&(speaksOfFiles(talk)||saves.test(talk))&&cannotSave.test(talk)&&!declines.test(request)&&!before.includes(talk.split('\n')[0])
    ?text.slice(0,from)+text.slice(at):text
}
// After "How do I save the letter as a PDF?" the small model told it once more below the next letter, and the PDF ended with
// "---" and "Now you can copy this text and paste it into a word processor, then save it as a PDF."
const divider=/^[ \t]*[-*_]{3,}[ \t]*$/gmu
const thisText='(?:it|this|(?:the|this|your) (?:above |whole |full |finished )?(?:letter|text|message|document)(?: above)?)',thisTextHebrew='(?:אותו|אותה|את זה|את ה(?:מכתב|מסמך|טקסט|הודעה)(?: ה?זה| ה?זו| ה?זאת)?)'
const savesThis=new RegExp('\\b(?:save|export|download|convert|turn) '+thisText+' (?:directly )?(?:as|to|into|in) (?:an? )?(?:pdf|word|docx|file)\\b|\\b(?:copy|paste) (?:and paste )?'+thisText+'(?!\\p{L})[^.\\n]{0,80}\\b(?:into|in|to)\\b[^.\\n]{0,40}\\b(?:word|google docs)\\b|'+
  '(?<!\\p{L})ו?(?:לשמור|להפוך|להמיר|לייצא|להפיק) '+thisTextHebrew+' (?:ישירות )?(?:[כלב][־-]? ?)(?:(?:קובץ|מסמך|פורמט) ?)?(?:pdf|word|docx|וורד)(?!\\p{L})|(?<!\\p{L})ו?(?:להעתיק|להדביק|תעתיקי?|העתיקו?|העתק) '+thisTextHebrew+'(?!\\p{L})[^.\\n]{0,60}(?:word|google docs|וורד|מעבד תמלילים)','iu')
const aboutSaving=/\bhow (?:to|do|does|can|you|they|we|i)\b|\bgoogle docs\b|(?<!\p{L})(?:איך|כיצד)(?!\p{L})/iu,postscript=/^[^\p{L}]*(?:p\. ?s\b|ps\s*[:.]|נ["״.]{0,2}ב(?!\p{L}))/iu
/** The person's own text without a last part that only tells how to make a file of it. `before` is the version that is changed.
 * A request or a text that is about files itself keeps everything. */
export function withoutSavingSteps(text:string,request:string,before=''){
  const about=request.replace(saving,' '),at=[...text.matchAll(divider)].at(-1)?.index
  if(at===undefined||!text.slice(0,at).trim()||aboutSaving.test(request)||speaksOfFiles(about)||saves.test(about)||speaksOfFiles(before))return text
  const below=text.slice(at).replace(divider,'').trim()
  return below.length<=900&&savesThis.test(below)&&!postscript.test(below)?text.slice(0,at).trimEnd():text
}
// Below the shorter letter it also said "✅ This version is shorter and clearer. 📌 The PDF has been generated and is ready for download."
// and "You can now save it to your device. Let me know if you'd like any further adjustments.", and all of it stood in the PDF.
const ownRemark=new RegExp('^[^\\p{L}\\p{N}]*(?:(?:note|הערה)[^\\p{L}\\p{N}]+)?(?:this (?:\\p{L}+ )?(?:version|revision)(?!\\p{L})[\\s\\S]{0,240}?(?<!\\p{L})(?:short|concise|brief|clear|polite|formal|friendl|warm|professional|simple|easy to (?:read|understand)|tone|wording|words|sentences|language|original|content|structure|saved as)|'+
  '(?:the|your) (?:pdf|word (?:document|file)|file) (?:has been|was|is) (?:now )?(?:generated|created|saved|exported|converted|ready)(?!\\p{L})|you can now (?:save|download|export) (?:'+thisText+'|(?:the|this|your) (?:pdf|file|word (?:file|document)|version))(?!\\p{L})(?! (?!(?:as|to|into|in|on|or|and|for|by|if|directly)(?!\\p{L}))\\p{L})|'+
  'ה?גרסה ה?(?:זו|זאת|קצרה|חדשה|מעודכנת)(?!\\p{L})[\\s\\S]{0,240}?(?:קצר|תמצית|ברור|מנומס|רשמי|ידידות|חמ|פשוט|קל לקריאה|ניסוח|מילים|משפטים|שפה|מקור|תוכן|מבנה)|(?:קובץ ה)?[־-]?(?:ה[־-]?)?(?:pdf|קובץ|מסמך ה[־-]?word) (?:נוצר|הופק|נשמר|יוצא|מוכן)(?!\\p{L})|(?:עכשיו |כעת )?(?:אפשר|ניתן|תוכלי?) (?:עכשיו |כעת )?ל(?:שמור|הוריד|ייצא) (?:'+thisTextHebrew+'|את ה(?:קובץ|[־-]?pdf|גרסה))(?!\\p{L}))','iu')
const offersMore=/^[^\p{L}\p{N}]*(?:let me know if you(?:[’']d| would) like|would you like me to|אם (?:תרצ[יהו]|את רוצה|אתה רוצה)|אשמח ל)/iu
const aboutVersions=/\b(?:versions?|revisions?|updates?|apps?|software|releases?|websites?|programs?)\b|גרס(?:ה|ת|אות)|עדכון|אפליקצי|תוכנ[הת]|אתר/iu
/** A changed text of the person's own without last parts in which the model speaks about its new version or about the file.
 * What stood in the text before stays, and so does everything when the text or the request is about files or versions. */
export function withoutOwnRemarks(text:string,request:string,before:string){
  const known=request.replace(saving,' ')+'\n'+before
  if(speaksOfFiles(known)||saves.test(known)||aboutVersions.test(known))return text
  const remark=(part:string)=>ownRemark.test(part)&&!before.includes(part.trim())
  return withoutLastParts(text,(part,above)=>remark(part)||offersMore.test(part)&&!before.includes(part.trim())&&remark(above))
}

// Such an answer can also look like a letter. Asked for a letter to a landlord,
// it wrote "Hello Mr. Novak, ... I cannot prepare an exact letter for your
// request. If you give me more details ... Regards, the system". A real letter
// may say "I cannot write to everybody", but it does not talk about the request.
const textKind=/letter|message|text|e-?mail|invitation|speech|greeting|מכתב|הודעה|טקסט|מייל|הזמנה|נאום|ברכה/iu
const cannotWrite=/\bi(?: can(?:not|[’']t| not)| am (?:unable|not able) to|[’']m (?:unable|not able) to) (?:write|prepare|draft|compose|create|generate|produce)\b[^.!?\n]{0,40}\b(letter|message|text|e-?mail|invitation|speech|greeting)\b|(?<!\p{L})(?:אני )?(?:לא (?:יכולה?|אוכל|ניתן)|אינ?ני יכולה?|אין באפשרותי) (?:להכין|לכתוב|ליצור|לנסח|לחבר)(?!\p{L})[^.!?\n]{0,40}(?<!\p{L})ה?(מכתב|הודעה|טקסט|מייל|הזמנה|נאום|ברכה)(?!\p{L})/iu
const aboutRequest=/\b(?:your|this|the) request\b|\b(?:more|further|additional|specific|exact|enough|no|the) (?:information|details)\b|\b(?:language model|ai assistant)\b|(?<!\p{L})[לב]?ה?(?:בקשה (?:שלך|שלכם|הזו|הזאת)|בקשתך|בקשתכם)(?!\p{L})|(?<!\p{L})(?:אין לי|ללא|בלי) (?:מספיק )?(?:מידע|פרטים|גישה)(?!\p{L})|(?<!\p{L})(?:פרטים|מידע) (?:נוספים|נוסף|מדויקים|מדויק)(?!\p{L})|(?<!\p{L})(?:מודל שפה|בינה מלאכותית)(?!\p{L})/iu
// "Dana, I can't write the speech without more details" is a real message. The request names the speech too, after the message.
const hiddenRefusal=(text:string,request:string)=>{
  const found=cannotWrite.exec(text),kind=(found?.[1]??found?.[2])?.toLowerCase()
  return !!kind&&aboutRequest.test(text)&&request.toLowerCase().indexOf(kind)<=Math.max(0,request.search(textKind))
}
/** The text refuses the request. A letter that is meant to say no does not count.
 * `before` is the version that is changed, and empty for a new text and for a translation. */
export const refuses=(text:string,request:string,before='')=>(refusal.test(text)||hiddenRefusal(text,request))&&!declines.test(request)||!!before&&explainsSaving(text,request,before)

// Asked to raise a rent that the letter does not mention, it wrote about the
// request: "The rent has been adjusted." In 126 measured changes at least a
// third of the words were in both texts, in such replies never more than 28%.
const common=new Set('the and for has have had been was were are that this with you your not but can will would from any all our their its they him her she who what when please let know may could should there here into about more than also only then them these those הוא היא אני שלי שלך זאת אבל אשר כדי יותר רק עוד הם הן לנו לכם'.split(' '))
export function otherText(before:string,after:string){
  const words=(text:string)=>new Set((text.toLowerCase().match(/\p{L}{3,}/gu)??[]).filter(word=>!common.has(word)))
  const was=words(before),now=words(after)
  return was.size>=12&&[...was].filter(word=>now.has(word)).length<Math.min(was.size,Math.max(1,now.size))/3
}

/** One line in the place of a whole letter, with hardly a word of it or of the request, is an answer and no letter. */
export const onlyAnswers=(before:string,after:string,request:string)=>!after.trim().includes('\n')&&before.split('\n').filter(line=>line.trim()).length>2&&otherText(before+'\n'+request,after)

// The local model may only write a quotation mark differently: ש\"ח for ש"ח.
const spelled=(text:string)=>text.replace(/\\(?=["'“”״׳])/gu,'').replace(/[^\S\n]+$/gmu,'').trim()
export const sameText=(before:string,after:string)=>spelled(before)===spelled(after)

/** The share of the different words of the earlier text that the new one still has. */
export function keptWords(before:string,after:string){
  const words=(text:string)=>new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])
  const now=words(after),earlier=[...words(before)]
  return earlier.filter(word=>now.has(word)).length/Math.max(1,earlier.length)
}

/** One sentence or line was to change. The share of the words of all the others that the new text still has.
 * In 40 recorded changes it was at least .79, and at most .53 when most of the letter was lost. */
export function restKept(before:string,after:string,sentences:boolean){
  const words=(text:string)=>[...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])],now=new Set(words(after))
  const parts=before.split(sentences?/(?<=[.!?:])\s+|\n+/u:/\n+/u).map(words).filter(part=>part.length).map(part=>({all:part.length,kept:part.filter(word=>now.has(word)).length}))
  if(parts.length<3)return 1
  const changed=parts.reduce((a,b)=>b.kept/b.all<a.kept/a.all||b.kept/b.all===a.kept/a.all&&b.all>a.all?b:a),rest=parts.filter(part=>part!==changed)
  return rest.reduce((sum,part)=>sum+part.kept,0)/rest.reduce((sum,part)=>sum+part.all,0)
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
export function givenTitle(raw:string,text=''){
  const line=raw.split('\n').map(part=>part.trim()).find(Boolean)??''
  const title=line.replace(/^#+\s*/u,'').replace(/\*\*|__|\x60/gu,'').replace(/^(?:(?:new |suggested )?title|ה?כותרת(?: ה?חדשה)?)\s*:\s*/iu,'')
    .replace(/^.*(?:→|->)\s*/u,'').replace(/^["“”„״«']+|["“”״»']+\.?$/gu,'').trim()
  // "Hello Noa,", "Today, 5 April 2025" and "I am ill today." are the first line of the letter.
  const first=text.trim().split('\n')[0].trim(),flat=(part:string)=>(part.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).join(' ')
  const opens=!!first&&flat(first).startsWith(flat(title))&&/[,.:!]$|(?<!\d)20\d\d(?!\d)/u.test(first)
  return title.length<=120&&!/[\p{C}]|,$/u.test(title)&&!opens&&!onlyReports(title)?title:''
}

// Check numbers at the same positions, including sign, decimals and units
// like percent. An unchanged bag of numbers would miss swapped columns.
export function sameTableValues(before:string,after:string){
  const data=(body:string)=>writingBlocks(body).flatMap(block=>block.rows?
    [block.rows.map(row=>row.map(cell=>cell.match(/[+−-]?\d+(?:[.,]\d+)*%?/g)??[]))]:[])
  const was=data(before)
  return was.length===0||JSON.stringify(was)===JSON.stringify(data(after))
}
