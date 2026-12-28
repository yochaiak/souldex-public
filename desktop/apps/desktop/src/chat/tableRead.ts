// A table from the paperclip, read completely and exactly, so that the program can
// calculate on it. A value that cannot be read for certain is named and never guessed.
import {spreadsheetCellText} from './officeImport'
import type {Attachment} from './kinds'

/** A decimal number without rounding: units divided by ten to the power of scale. */
export type Exact={units:bigint,scale:number}
/** The days that a cell stands for, as 20260722. A month alone covers all of its days. */
export type Days={from:number,to:number}
export type Cell={text:string,number?:Exact,days?:Days,sign?:string}
export type Row={id:number,cells:Cell[]}
export type Column={name:string,index:number,kind:'number'|'date'|'text'|'empty',
  /** Digits after the decimal mark, as the column shows them. */
  digits:number,decimal:'.'|',',percent?:boolean,
  /** The one currency sign that every amount has. Several make a sum impossible. */
  sign?:string,signs:string[],after?:boolean,
  /** Rows with something else than a number or a date, with a date that has two meanings, or with a formula whose result was not saved. */
  odd:number[],unclear?:'number'|'date',unsaved:number[]}
/** Why the attachment does not hold a whole table. */
export type Gap={why:'rows',from:number,to:number}|{why:'header'|'columns'|'tables'|'size',row?:number}
export type Table={file:string,sheet?:string,
  /** The first and the last column, when another table stands beside this one. */
  part?:[string,string],columns:Column[],rows:Row[],
  /** Rows of the table that only add up the others. They are not counted. */
  sums:Row[],
  /** The other lines below the list, as "VAT", "Paid", "Balance due" or "Average". They count only when a question names them. */
  below?:Row[],gap?:Gap}

export const plainText=(s:string)=>s.normalize('NFKC').replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff\u00ad]/gu,'').replace(/\s+/gu,' ').trim()

// Exact arithmetic.
const power=(n:number)=>10n**BigInt(n)
const size=(n:bigint)=>n<0n?-n:n
export const exact=(units:bigint|number,scale=0):Exact=>({units:BigInt(units),scale})
const widen=(x:Exact,scale:number)=>x.units*power(scale-x.scale)
export function add(a:Exact,b:Exact):Exact{const scale=Math.max(a.scale,b.scale);return {units:widen(a,scale)+widen(b,scale),scale}}
export const minus=(a:Exact,b:Exact)=>add(a,{units:-b.units,scale:b.scale})
export const times=(a:Exact,b:Exact):Exact=>({units:a.units*b.units,scale:a.scale+b.scale})
export function compare(a:Exact,b:Exact){const d=minus(a,b).units;return d<0n?-1:d>0n?1:0}
function quotient(a:bigint,b:bigint){
  const half=size(a)*2n+size(b),q=half/(size(b)*2n)
  return a<0n!==b<0n?-q:q
}
/** Rounded half away from zero, as people round. */
export const round=(x:Exact,scale:number):Exact=>scale>=x.scale?{units:widen(x,scale),scale}:{units:quotient(x.units,power(x.scale-scale)),scale}
export const divide=(x:Exact,n:number,scale:number):Exact=>({units:quotient(x.units*power(Math.max(0,scale-x.scale)),BigInt(n)*power(Math.max(0,x.scale-scale))),scale})
export const isRound=(x:Exact,n:number,scale:number)=>{const q=divide(x,n,scale);return compare({units:q.units*BigInt(n),scale},x)===0}
export function shorten(x:Exact):Exact{let {units,scale}=x;while(scale>0&&units%10n===0n){units/=10n;scale--}return {units,scale}}

/** A number in the way the column writes it. */
export function show(x:Exact,c?:Pick<Column,'digits'|'decimal'|'sign'|'after'|'percent'>,digits=c?.digits??x.scale){
  const n=round(x,digits),text=size(n.units).toString().padStart(digits+1,'0'),whole=text.slice(0,text.length-digits),mark=c?.decimal??'.'
  const body=whole.replace(/\B(?=(?:\d{3})+$)/gu,mark===','?'.':',')+(digits?mark+text.slice(-digits):'')+(c?.percent?'%':'')
  return (n.units<0n?'-':'')+(c?.sign?c.after?body+' '+c.sign:c.sign+body:body)
}

// Numbers as people and programs write them.
const currency=/₪|\$|€|£|¥|(?<!\p{L})(?:ils|nis|usd|eur|gbp|chf|ש["״'׳]{0,2}ח|שקל(?:ים)?|דולר(?:ים)?|אירו|יורו)(?!\p{L})/iu
type Shape={core:string,negative:boolean,percent:boolean,sign?:string,after:boolean}
function shape(raw:string):Shape|undefined{
  let s=raw.replace(/[\u00a0\u2000-\u200a\u202f]/gu,' ').trim(),negative=false
  const found=currency.exec(s),sign=found?.[0],after=!!found&&/\d/u.test(s.slice(0,found.index))
  if(found)s=(s.slice(0,found.index)+s.slice(found.index+found[0].length)).trim()
  if(/^\(.+\)$/u.test(s)){negative=true;s=s.slice(1,-1).trim()}
  if(/^[-−–]/u.test(s)){negative=!negative;s=s.slice(1).trim()}
  else if(/\d ?[-−–]$/u.test(s)){negative=!negative;s=s.slice(0,-1).trim()}
  s=s.replace(/^\+/u,'')
  const percent=/ ?[%٪]$/u.test(s)
  if(percent)s=s.replace(/ ?[%٪]$/u,'')
  if(/^(?:\d[\d.,'’ ]*|[.,]\d+)$/u.test(s)&&!/[.,'’ ]$/u.test(s))return {core:s.replace(/’/gu,"'"),negative,percent,sign,after}
}
function parse(core:string,decimal:'.'|','):Exact|undefined{
  const parts=core.split(decimal)
  if(parts.length>2)return
  const [whole,fraction='']=parts,groups=whole.split(/[.,' ]/u),marks=new Set(whole.replace(/\d/gu,''))
  if(!/^\d*$/u.test(fraction)||marks.size>1||groups.length>1&&(!/^\d{1,3}$/u.test(groups[0])||groups.slice(1).some(g=>g.length!==3)))return
  return {units:BigInt(groups.join('')+fraction||'0'),scale:fraction.length}
}
// "1.234" and "1,234" can be a thousand or a little more than one. Everything else decides.
function decimalMark(core:string):'.'|','|'?'|undefined{
  const point=core.lastIndexOf('.'),comma=core.lastIndexOf(',')
  if(point>=0&&comma>=0)return point>comma?'.':','
  const mark=point>=0?'.':comma>=0?',':undefined
  if(!mark)return
  const other=mark==='.'?',':'.'
  if(core.split(mark).length>2)return other
  return /^[1-9]\d{0,2}[.,]\d{3}$/u.test(core)?'?':mark
}
// A spreadsheet stores binary numbers, 8099.1 as 8099.099999999999. It keeps 15 digits.
function stored(raw:string):Exact|undefined{
  // "12E400" is an article, and no number that a spreadsheet can hold.
  if(!/^-?\d+(?:\.\d+)?(?:e[+-]?\d{1,3})?$/iu.test(raw)||!Number.isFinite(Number(raw)))return
  const text=/e/iu.test(raw)||raw.includes('.')&&raw.replace(/\D/gu,'').replace(/^0+/u,'').length>15?Number(raw).toPrecision(15):raw
  const [mantissa,exponent='0']=text.toLowerCase().split('e'),[whole,fraction='']=mantissa.split('.'),shift=Number(exponent)
  if(Math.abs(shift)>40)return
  const scale=fraction.length-shift
  return shorten(scale<0?{units:BigInt(whole+fraction)*power(-scale),scale:0}:{units:BigInt(whole+fraction),scale})
}

// Dates.
const monthNames=['jan(?:uary)?|ינואר|ינו','feb(?:ruary)?|פברואר|פבר','mar(?:ch)?|מרץ|מרס','apr(?:il)?|אפריל|אפר','may|מאי','june?|יוני','july?|יולי','aug(?:ust)?|אוגוסט|אוג','sept?(?:ember)?|ספטמבר|ספט','oct(?:ober)?|אוקטובר|אוק','nov(?:ember)?|נובמבר|נוב','dec(?:ember)?|דצמבר|דצמ'].map(p=>new RegExp('^(?:'+p+")['׳.]?$",'iu'))
export const monthNumber=(word:string)=>monthNames.findIndex(p=>p.test(word))+1
const lastDay=(y:number,m:number)=>new Date(Date.UTC(y,m,0)).getUTCDate()
export function dayNumber(y:number,m:number,d:number){return y>=1800&&y<=2200&&m>=1&&m<=12&&d>=1&&d<=lastDay(y,m)?y*10000+m*100+d:undefined}
export function monthDays(y:number,first:number,last=first):Days{return {from:y*10000+first*100+1,to:y*10000+last*100+lastDay(y,last)}}
type Order='day'|'month'|undefined
const fullYear=(s:string)=>s.length===2?2000+Number(s):Number(s)
const one=(day:number|undefined):Days|undefined=>day===undefined?undefined:{from:day,to:day}
export function readDays(raw:string,order:Order):Days|undefined{
  const text=raw.replace(/[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?: ?[ap]m)?(?:Z|[+-]\d{2}:?\d{2})?$/iu,'').trim()
  let m=/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(text)
  if(m)return one(dayNumber(Number(m[1]),Number(m[2]),Number(m[3])))
  m=/^(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})$/u.exec(text)
  if(m)return order&&one(dayNumber(fullYear(m[4]),Number(m[order==='day'?3:1]),Number(m[order==='day'?1:3])))
  m=/^(?:(\d{4})[-/.](\d{1,2})|(\d{1,2})[-/.](\d{4}))$/u.exec(text)
  if(m){const y=Number(m[1]??m[4]),n=Number(m[2]??m[3]);return dayNumber(y,n,1)?monthDays(y,n):undefined}
  const words=text.replace(/,/gu,' ').split(/[\s-]+/u),at=words.findIndex(w=>monthNumber(w.replace(/^ב/u,''))||monthNumber(w))
  if(at<0||words.length>3)return
  const month=monthNumber(words[at])||monthNumber(words[at].replace(/^ב/u,'')),rest=words.filter((_,i)=>i!==at)
  if(!rest.every(w=>/^\d{1,4}\.?(?:st|nd|rd|th)?$/iu.test(w)))return
  const year=rest.at(-1)!
  if(rest.length===1)return /^\d{4}$/u.test(year)?monthDays(Number(year),month):undefined
  if(rest.length===2&&/^(?:\d{4}|\d{2})$/u.test(year))return one(dayNumber(fullYear(year),month,parseInt(rest[0])))
}
function dateOrder(values:string[],hebrew:boolean):Order|'both'{
  let first=false,second=false,point=false
  for(const v of values){
    const m=/^(\d{1,2})([./-])(\d{1,2})\2(?:\d{4}|\d{2})(?!\d)/u.exec(v)
    if(!m)continue
    first||=Number(m[1])>12;second||=Number(m[3])>12;point||=m[2]==='.'
  }
  return first&&second?'both':first||point||!second&&hebrew?'day':second?'month':undefined
}

const nothing=/^(?:|[-–—?./]+|n\/?a|none|null|nil|אין|ללא|ריק)$/iu
// What a spreadsheet writes in place of a result.
const failed=/^#(?:ref!|n\/a|div\/0!|value!|name\?|num!|null!|spill!|calc!|getting_data)$/iu
type Raw={id:number,cells:string[],unsaved?:number[]}
const letters=(n:number):string=>n<26?String.fromCharCode(65+n):letters(Math.floor(n/26)-1)+String.fromCharCode(65+n%26)

/** Every record of a CSV file, with quotes, or nothing when the quotes do not fit. */
function records(text:string,mark:string):string[][]|undefined{
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,i=0
  for(;i<text.length;i++){
    const c=text[i]
    if(quoted){
      if(c!=='"')cell+=c
      else if(text[i+1]==='"'){cell+='"';i++}
      else{quoted=false;if(i+1<text.length&&![mark,'\n','\r'].includes(text[i+1]))return}
    }else if(c==='"'&&!cell.trim()){quoted=true;cell=''}
    else if(c===mark){row.push(cell);cell=''}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell=''}
    else cell+=c
  }
  if(quoted)return
  if(cell||row.length){row.push(cell);rows.push(row)}
  return rows
}
function separated(text:string,name:string):{rows:Raw[],mark:string}|undefined{
  let body=text.replace(/^\ufeff/u,''),given=/^sep=(.)\r?\n/iu.exec(body)?.[1]
  if(given)body=body.slice(body.indexOf('\n')+1)
  let best:{rows:string[][],score:number,mark:string}|undefined
  for(const mark of given?[given]:/\.tsv$/iu.test(name)?['\t']:[',',';','\t','|']){
    const rows=records(body,mark)
    if(!rows?.length)continue
    const widths=new Map<number,number>()
    for(const r of rows)if(r.some(c=>c.trim()))widths.set(r.length,(widths.get(r.length)??0)+1)
    const [width,count]=[...widths].sort((a,b)=>b[1]-a[1]||b[0]-a[0])[0]??[0,0]
    const score=width>1?count/[...widths.values()].reduce((a,b)=>a+b,0)*100+Math.min(width,50)/100:0
    if(!best||score>best.score)best={rows,score,mark}
  }
  const shift=given?2:1
  return best&&{mark:best.mark,rows:best.rows.map((cells,i)=>({id:i+shift,cells:cells.map(plainText)}))}
}
function worksheet(lines:string[]):Raw[]|undefined{
  const rows:Raw[]=[]
  for(const line of lines){
    const row:Raw={id:0,cells:[]}
    for(const entry of line.split('\t')){
      const item=/^([A-Z]{1,3})([1-9]\d{0,6})(\*)?: ([^\t\r\n]*)$/u.exec(entry)
      if(!item||row.id&&Number(item[2])!==row.id)return
      row.id=Number(item[2])
      const at=[...item[1]].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1
      row.cells[at]=plainText(spreadsheetCellText(item[4]))
      if(item[3]&&!item[4])(row.unsaved??=[]).push(at)
    }
    rows.push({...row,cells:Array.from(row.cells,c=>c??'')})
  }
  return rows
}

const label=(s:string)=>!!s&&!shape(s)&&!readDays(s,'day')
export const sumWord=/^(?:(?:grand|sub|overall|final|end|full)[- ]?)?(?:totals?|sums?)(?: (?:amount|sum|all|overall))?[:=]?$|^(?:altogether|all together|in total|overall)[:=]?$|^(?:ה?סה["״']{0,2}כ|ה?סך(?: ה?כו?ל)?|בסך הכו?ל|ה?סיכום|ה?סכום ה?(?:כולל|סופי)|סה["״']{0,2}כ כללי|סך הכו?ל כללי|ביחד)[:=]?$/iu
/** "Total price", "Order total": a sum when the amount fits. */
const sumStart=/^(?:(?:grand|sub|overall|final|end|full)[- ]?)?(?:totals?|sums?)[ :(]|[ -](?:totals?|sums?)[:=]?$|^(?:סה["״']{0,2}כ|סך(?: ה?כו?ל)?|סיכום)[ :(]/iu
/** A column that counts or names the rows: "No", "Invoice #", "Month". */
export const counting=/^(?:.+ )?(?:#|no|nr|num|number|id|code)\.?$|^(?:invoice|order|receipt|row|line|day|week|month|quarter|year|מס['׳]?(?: .+)?|מספר(?: .+)?|קוד(?: .+)?|חשבונית|הזמנה|קבלה|שורה|יום|שבוע|חודש|רבעון|שנה)$/iu
const most=<T>(items:T[],test:(x:T)=>boolean)=>items.filter(test).length
/** The sum of a part, or one that something has to be added to. */
export const partSum=/^sub|(?<!\p{L})(?:before|excl\p{L}*|without|net|לפני|ללא|בלי|ביניים)(?!\p{L})/iu
/** With exactly the sum of the rows above them these are sums too: "Net", "Gross", "Amount before VAT", "To pay", "Final price", "Gesamt". */
const sumNear=/^(?:the |our |your )?(?:final|full|whole|entire|overall|invoice|order|bill|contract|project)(?: (?:invoice|order|contract|project))? (?:amount|price|costs?|sum|value|charge)$|^please pay$|^ה?(?:סכום|מחיר|עלות|חיוב) ה?(?:כולל|כוללת|סופית?|מלאה?|חשבונית|הזמנה|עסקה|הצעה)$|^(?:(?:zwischen|gesamt|end)?summe|gesamt\p{L}*|endbetrag|rechnungsbetrag|insgesamt|montant|somme|importe|suma|totale|totaal|razem|toplam|итого|всего|сумма|المجموع|الإجمالي|الاجمالي|مجموع)(?!\p{L})|(?<!\p{L})(?:net|gross|taxable|payable|due|to pay|נטו|ברוטו|ביניים|חייב|לתשלום|לשלם|לפירעון|(?:before|after|excl\p{L}*|incl\p{L}*|without|with|לפני|אחרי|לאחר|כולל|ללא|בלי|עם)[^\p{L}]+(?:the )?(?:vat|tax|gst|discount|ה?מע["״']{0,2}מ|ה?הנחה))(?!\p{L})/iu
/** "Shipping" between two sums is a part of the second one. */
const extraWord=/(?<!\p{L})(?:shipping|delivery|postage|freight|handling|service|fees?|surcharge|tip|gratuity|rounding|credit|משלוח|הובלה|שירות|דמי|עמלה|עיגול|טיפ|תוספת|זיכוי)(?!\p{L})/iu
/** What stands below a sum and is no part of the list: "Paid", "Balance due", "Still open", "VAT 18%", "Average per month". "Tax office" and "Payment to Dana" are rows. */
const footWord=/(?<!\p{L})[הוש]{0,2}(?:paid|unpaid|prepaid|open|payments?|received|deposit|advance|balance|due|owed|owing|outstanding|remaining|remainder|rest|left|average|avg|mean|median|budget|target|planned|allowance|available|difference|variance|surplus|overrun|vat|tax|gst|mwst|tva|iva|discount|rebate|שול(?:ם|מו|מה)|תשלום|תשלומים|לתשלום|מקדמה|התקבל\p{L}{0,2}|קיבלנו|יתר[הת]?|נותר|נשאר|חוב|פתוח|ממוצע|חציון|תקציב|מתוכנן|יעד|הפרש|חריגה|עודף|מע["״']{0,2}מ|הנחה)(?!\p{L})/giu
const besideFoot=/(?<!\p{L})(?:already|so far|still|yet|not|less|minus|amount|total|over|under|to|pay|be|on|by|in|with|via|the|our|my|your|of|per|and|now|today|down|first|second|last|final|card|credit|cash|cheque|check|bank|transfer|month(?:ly)?|year(?:ly)?|כבר|עד|כה|עוד|עדיין|לא|טרם|פחות|ה?סכום|כולל|לשלם|היום|מראש|ראשון|ראשונה|שני|שנייה|אחרון|של|ב?מזומן|ב?אשראי|ב?כרטיס|ב?העברה|בנקאית|ל?חודש|חודשי|ל?שנה|שנתי)(?!\p{L})/giu
export const footTitle=(s:string)=>s.search(footWord)>=0&&!/\p{L}/u.test(s.replace(footWord,'').replace(besideFoot,''))
/** These can have a number in every column. */
const evenTitle=/average|avg|mean|median|budget|target|difference|variance|ממוצע|חציון|תקציב|יעד|הפרש/iu

const paidLine=/(?<!\p{L})(?:paid|prepaid|payments?|deposit|advance|received|ש?שול(?:ם|מו|מה)|תשלום|תשלומים|מקדמה|התקבל\p{L}*|קיבלנו)(?!\p{L})/iu,offLine=/(?<!\p{L})(?:discount|rebate|ה?הנחה|הנחת)(?!\p{L})/iu
/** A discount is taken off, also when it has no minus. */
export const lessWord=/(?<!\p{L})(?:discounts?|rebate|less|minus|credit|deduct\p{L}*|withh\p{L}*|ה?הנחה|זיכוי|ב?ניכוי|קיזוז)(?!\p{L})/iu
/** "VAT" or "Shipping" below a subtotal still has to be added, and "Paid" or "Average" not. */
export const addsUp=(s:string)=>/(?<!\p{L})ה?(?:vat|tax|gst|mwst|tva|iva|discount|מע["״']{0,2}מ|מס|הנחה)(?!\p{L})/iu.test(s)||!paidLine.test(s)&&(extraWord.test(s)||lessWord.test(s))
/** Everything below the list, in its order: its sums, "VAT", "Paid", "Balance due". Empty when nothing stands there or only a sum. */
export const footLines=(t:Table)=>t.below?[...t.sums.filter(r=>r.id>t.rows.at(-1)!.id),...t.below].sort((a,b)=>a.id-b.id):[]
/** The words of such a line. */
export const titleOf=(r:Row)=>r.cells.find(c=>c.text&&!c.days&&!c.number)?.text??''

const averageTitle=/^\s*(?:average|mean|avg|median|ממוצע|חציון)(?!\p{L})/iu
/** With exactly the sum everything is paid. A deposit of this size can be a row. */
const allPaid=/(?<!\p{L})(?:paid|prepaid|payments?|received|ש?שול(?:ם|מו|מה)|תשלום|תשלומים|התקבל\p{L}*|קיבלנו)(?!\p{L})/iu
const openLine=/(?<!\p{L})[הוש]{0,2}(?:unpaid|not (?:yet )?paid|balance|due|owed|owing|outstanding|remaining|remainder|rest|left|open|to pay|payable|יתר[הת]?|נותר|נשאר|חוב|פתוח|לתשלום|לשלם|(?:עוד )?(?:לא|טרם) שולם)(?!\p{L})/iu
const planLine=/(?<!\p{L})(?:budget|target|planned|allowance|תקציב|מתוכנן|יעד)(?!\p{L})/iu,gapLine=/(?<!\p{L})(?:left|remaining|remainder|rest|available|difference|variance|surplus|overrun|under|over|הפרש|חריגה|עודף|נותר|נשאר|יתר[הת]?)(?!\p{L})/iu
/** Nobody calls a row of a list like this, when it has no day, quantity or price. */
const clearLine=/(?<!\p{L})(?:average|avg|mean|median|budget|target|paid|unpaid|prepaid|received|due|owed|owing|outstanding|remaining|remainder|left|still|balance|ממוצע|חציון|תקציב|יעד|שול(?:ם|מו)|יתר[הת]?|נותר|נשאר|לתשלום|חוב)(?!\p{L})/iu
/** The title stands before its amount. "300, open" is an amount with its status. */
const titled=(r:Row)=>r.cells.findIndex(c=>!!c.text&&!c.number)<r.cells.findIndex(c=>!!c.number)
const statusColumn=/(?<!\p{L})(?:status|state|סטטוס|סטאטוס|מצב)(?!\p{L})/iu
const sumLine=(s:string)=>sumWord.test(s)||sumStart.test(s)||sumNear.test(s)

/** The lines below a list one after the other, calculated along: "VAT" is added, "Discount" and "Paid" are taken off. sums: "Total", and "To pay" after a discount. rest: what is left after "Paid", which is no sum. sure: the amounts fit, so nothing of it is a row. */
function follow(t:Table,block:Row[]):{sums:Row[],rest:Row[],sure:boolean}{
  const numbers=t.columns.filter(c=>c.kind==='number'),filled=(c:Column)=>most(block,r=>!!r.cells[c.index].number),top=Math.max(...numbers.map(filled)),c=numbers.filter(c=>filled(c)===top).at(-1),sums:Row[]=[],rest:Row[]=[]
  if(!c||!top)return {sums,rest,sure:false}
  const size=(x:Exact):Exact=>x.units<0n?{...x,units:-x.units}:x,near=(a:Exact,b:Exact)=>compare(size(minus(a,b)),exact(1,2))<=0
  const own=t.rows.flatMap(r=>r.cells[c.index].number??[]),list=own.reduce(add,exact(0));let run=list,plan:Exact|undefined,paid=false,sure=false
  if(!own.length)return {sums,rest,sure}
  for(const [i,r] of block.entries()){
    const n=r.cells[c.index].number,s=titleOf(r),came=paidLine.test(s)&&!offLine.test(s);if(!n)continue
    if(averageTitle.test(s)){const x=divide(list,own.length,6);sure||=near(x,n)||compare(round(x,n.scale),n)===0}
    else if(planLine.test(s))plan=n
    else if(plan&&gapLine.test(s))sure||=near(size(minus(plan,list)),size(n))
    else if((sumLine(s)||openLine.test(s))&&near(n,run)){if(paid){sure=true;if(openLine.test(s))rest.push(r)}else{sums.push(r);sure||=i>0}}
    else if(!came&&lessWord.test(s))run=minus(run,size(n))
    else if(!came&&addsUp(s))run=add(run,n)
    // "Paid 200", "Cash 200"
    else if(!sumLine(s)){if(own.length>1&&near(size(n),run)&&allPaid.test(s)&&titled(r))sure=true;paid=true;run=minus(run,size(n))}
  }
  return {sums,rest,sure}
}

/** Are these rows closing lines? last: the row of the last sum. A further row of the list has its day and most of the other cells. That it is not paid yet says nothing. */
function closing(t:Table,below:Row[],last:number,how:{late?:boolean,open?:boolean,sure:boolean,weak?:boolean}):boolean{
  const full=(r:Row,c:Column)=>{const x=r.cells[c.index];return c.kind==='number'?!!x.number:c.kind==='date'?!!(x.days||readDays(x.text,'day')||readDays(x.text,'month')):!!x.text}
  const usual=t.columns.filter(c=>c.name.search(footWord)<0&&most(t.rows,r=>full(r,c))>=t.rows.length*.8),day=usual.find(c=>c.kind==='date'),counts=usual.filter(c=>c.kind==='number')
  const foot=(r:Row)=>footTitle(titleOf(r))||r.id<last&&extraWord.test(titleOf(r)),alone=(r:Row)=>foot(r)&&!r.cells.some(x=>x.days)
  const ends=(r:Row)=>{
    const missing=usual.filter(c=>!full(r,c)).length
    if(day)return !full(r,day)&&(foot(r)||missing>1||r.cells.filter(x=>x.text).length<3)
    return alone(r)&&(missing>0||evenTitle.test(titleOf(r)))||missing>0&&counts.length>1&&counts.filter(c=>full(r,c)).length<2
  }
  if(!below.every(titleOf))return false
  // "50, open" below "50, paid" is a row with its status.
  if(usual.length===2&&!day&&how.open&&(usual.some(c=>statusColumn.test(c.name))||t.rows.some(r=>footTitle(titleOf(r)))||new Set(below.map(titleOf)).size<below.length))return false
  // Two columns say nothing about a line. After "Total" its name does, and otherwise the amounts have to fit.
  if(usual.length===2&&!day)return how.sure||(how.open||how.late?below.every(r=>averageTitle.test(titleOf(r))):how.weak?below.some(alone):alone(below[0]))
  // "Target, 3, 487.57, 1462.71" is the shop.
  const items=usual.some(c=>c.kind==='number'&&(counting.test(plainText(c.name))||/(?<!\p{L})(?:quantity|qty|pieces|units?|price|כמות|יחידות|מחיר)(?!\p{L})/iu.test(c.name)))
  if((how.late||how.open||items)&&below.some(r=>usual.every(c=>full(r,c))&&!averageTitle.test(titleOf(r))))return false
  return below.some(ends)&&below.every(r=>ends(r)||foot(r))&&(!how.open||how.sure||last>0||below.some(r=>clearLine.test(titleOf(r))))
}

/** Tables that stand side by side, with an empty column between them: one of them has rows where the other has none. */
function besides(all:Raw[]):[number,number][]{
  const has=(r:Raw,[from,to]:[number,number])=>r.cells.slice(from,to+1).some(c=>c)||!!r.unsaved?.some(i=>i>=from&&i<=to)
  const used:boolean[]=[],parts:[number,number][]=[]
  for(const r of all)for(let i=0;i<r.cells.length;i++)if(r.cells[i]||r.unsaved?.includes(i))used[i]=true
  for(let i=0;i<used.length;i++)if(used[i]){let to=i;while(used[to+1])to++;parts.push([i,to]);i=to}
  // A lonely column belongs to its neighbour.
  for(let i=0;i<parts.length;)if(parts.length>1&&parts[i][0]===parts[i][1]){
    if(i)parts[i-1][1]=parts[i][1];else parts[1][0]=parts[0][0]
    parts.splice(i,1)
  }else i++
  if(parts.length<2)return []
  const start=all.findIndex(r=>parts.every(p=>has(r,p))),rest=all.slice(start+1).filter(r=>parts.some(p=>has(r,p)))
  return start<0||rest.slice(0,-1).some(r=>!r.cells.some(c=>sumWord.test(c))&&parts.some(p=>!has(r,p)))?parts:[]
}
function build(file:string,sheet:string|undefined,all:Raw[],mark?:string):Table[]{
  const parts=besides(all)
  if(!parts.length)return [buildOne(file,sheet,all,mark)].filter((t):t is Table=>!!t)
  return parts.flatMap(([from,to])=>{
    const table=buildOne(file,sheet,all.map(r=>({id:r.id,cells:r.cells.slice(from,to+1),...(r.unsaved?{unsaved:r.unsaved.filter(i=>i>=from&&i<=to).map(i=>i-from)}:{})})),mark,from)
    return table?[{...table,part:[letters(from),letters(to)] as [string,string]}]:[]
  })
}
function buildOne(file:string,sheet:string|undefined,all:Raw[],mark?:string,first=0,list=false):Table|undefined{
  const workbook=!mark
  const rows=all.filter(r=>r.cells.some(c=>c)||r.unsaved?.length),place={file,...(sheet?{sheet}:{})}
  if(!rows.length)return
  const filled=(r:Raw)=>r.cells.filter(c=>c).length
  // A title or a date can stand above the header.
  const width=Math.max(...rows.slice(0,200).map(filled))
  let head=0
  while(head<Math.min(rows.length-1,20)&&width>1&&filled(rows[head])<Math.min(width,2)+Number(width>3))head++
  const names=rows[head]?.cells??[],values=names.filter(c=>c)
  // "Category, 2025, 2026" is a header too.
  const years=values.length>1&&label(values[0])&&values.slice(1).some(c=>/^(?:19|20)\d{2}$/u.test(c))&&values.slice(1).every(c=>label(c)||/^(?:19|20)\d{2}$/u.test(c))
  if(rows.length<=head+1||!values.length||!values.every(label)&&!years)return {...place,columns:[],rows:[],sums:[],gap:{why:'header'}}
  let body=rows.slice(head+1).filter(r=>r.cells.some((c,i)=>c&&c!==names[i]))
  // No spread over rows: a function call holds only about 65,000 values.
  const count=body.reduce((n,r)=>Math.max(n,r.cells.length),names.length)
  if(count>400)return {...place,columns:[],rows:[],sums:[],gap:{why:'size'}}
  const wide=body.find(r=>r.cells.slice(names.length).some(c=>c))
  if(!workbook&&wide)return {...place,columns:[],rows:[],sums:[],gap:{why:'columns',row:wide.id}}
  const hebrew=/[א-ת]/u.test(names.join('')),at=(r:Raw,i:number)=>r.cells[i]??''

  // Which mark is the decimal mark? The column decides, then the rest of the table, then the kind of file.
  const marks=Array.from({length:count},(_,i)=>{
    const found=new Set<string>()
    for(const r of body){const s=shape(at(r,i)),m=s&&decimalMark(s.core);if(m)found.add(m)}
    return found
  })
  const known=new Set(marks.flatMap(m=>[...m]).filter(m=>m!=='?'))
  // Files with semicolons come from places where the comma is the decimal mark.
  const doubtful=known.size?/$^/u:mark===';'?/\d[.,]\d{3}$/u:/\d\.\d{3}$/u
  const columns:Column[]=[],cells=body.map(()=>[] as Cell[])
  for(let i=0;i<count;i++){
    const texts=body.map(r=>at(r,i)),present=texts.filter(t=>!nothing.test(t)&&!failed.test(t)&&!sumWord.test(t)),own=marks[i],clear=[...own].filter(m=>m!=='?')
    const column:Column={name:names[i]||(texts.some(t=>t)?(hebrew?'עמודה ':'Column ')+letters(first+i):''),index:i,kind:present.length?'text':'empty',digits:0,decimal:'.',signs:[],odd:[],
      unsaved:body.filter(r=>r.unsaved?.includes(i)).map(r=>r.id)}
    let decimal=(clear.length===1?clear[0]:known.size===1?[...known][0]:'.') as '.'|','
    const raw=workbook&&present.every(t=>!shape(t)?.core.includes(','))
    const unclear=clear.length>1||!clear.length&&own.has('?')&&(raw?present.some(t=>/\.\d*0$/u.test(t)):known.size!==1&&(known.size>1||!workbook&&[...present].some(t=>doubtful.test(t))))
    if(raw)decimal='.'
    const numbers=texts.map(t=>{
      if(nothing.test(t))return
      const s=shape(t),n=raw&&/^-?\d/u.test(t)?stored(t)??(s&&parse(s.core,decimal)):s&&parse(s.core,decimal)
      return n&&{...s,number:s?.negative&&n.units>0n?{units:-n.units,scale:n.scale}:n}
    })
    const read=most(numbers,n=>!!n),lead=present.some(t=>/^0\d/u.test(t)&&!/^0\d*[.,]/u.test(t)),long=present.some(t=>/^\d{16,}$/u.test(t))
    const year=/^(?:year|fy|fiscal year|שנה|שנת)$/iu.test(plainText(names[i]??''))&&present.every(t=>/^(?:19|20)\d{2}$/u.test(t))
    const order=dateOrder(present,hebrew),days=texts.map(t=>year&&t?monthDays(Number(t),1,12):readDays(t,order==='both'?undefined:order))
    const dates=most(days,d=>!!d),dated=most(present,t=>!!readDays(t,'day')||!!readDays(t,'month'))
    if(year||present.length&&dated>=present.length*.8&&dated>read){
      column.kind='date'
      if(order==='both'||dates<dated)column.unclear='date'
      body.forEach((r,j)=>{if(texts[j]&&!nothing.test(texts[j])&&!days[j])column.odd.push(r.id)})
      texts.forEach((text,j)=>{cells[j][i]={text,...(days[j]?{days:days[j]}:{})}})
    }else if(read&&read>=present.length*.8&&!lead&&!long){
      column.kind='number';column.decimal=decimal
      if(unclear)column.unclear='number'
      const signs=[...new Set(numbers.map(n=>n?.sign??''))].filter(s=>s)
      column.signs=signs
      if(signs.length===1&&numbers.every(n=>!n||n.sign)){column.sign=signs[0];column.after=numbers.some(n=>n?.after)}
      column.percent=numbers.some(n=>n?.percent)&&numbers.every(n=>!n||n.percent)||undefined
      if(!column.percent&&numbers.some(n=>n?.percent))column.unclear='number'
      const digits=numbers.reduce((most,n)=>Math.max(most,n?.number.scale??0),0)
      // More than four digits come out of a calculation in the file, not from a price list.
      column.digits=digits>4?2:digits
      body.forEach((r,j)=>{if(!nothing.test(texts[j])&&!numbers[j])column.odd.push(r.id)})
      texts.forEach((text,j)=>{cells[j][i]={text,...(numbers[j]?{number:numbers[j]!.number,...(numbers[j]!.sign?{sign:numbers[j]!.sign}:{})}:{})}})
    }else{
      texts.forEach((text,j)=>{cells[j][i]={text}})
      // Only formulas without a result: amounts that nobody can read.
      if(!present.length&&(column.unsaved.length||texts.some(t=>failed.test(t)))){column.kind='number';column.odd=body.filter((_,j)=>texts[j]&&!nothing.test(texts[j])).map(r=>r.id)}
    }
    columns.push(column)
  }

  // A row at the end that adds up the others must not be counted again.
  const whole=body.map((r,j)=>({id:r.id,cells:cells[j]})),amounts=columns.filter(c=>c.kind==='number')
  const kept:Row[]=[],sums:Row[]=[]
  // The sums so far, from the first row and from the last sum on.
  const running=()=>({rows:0,sums:amounts.map(()=>exact(0))}),all_=running();let block=running()
  const adds=(r:Row,over:ReturnType<typeof running>)=>over.rows>1&&amounts.some((c,i)=>{const n=r.cells[c.index].number;return !!n&&n.units!==0n&&compare(n,over.sums[i])===0})
  const count_=(r:Row,over:ReturnType<typeof running>)=>{over.rows++;amounts.forEach((c,i)=>{const n=r.cells[c.index].number;if(n)over.sums[i]=add(over.sums[i],n)})}
  // 3 below 1 and 2 under "No" is the next row, even when its amount is as large as the others together.
  const listed=(r:Row,above?:Row)=>amounts.some((c,i)=>{
    const n=r.cells[c.index].number,last=above?.cells[c.index].number
    return !!n&&counting.test(plainText(c.name))&&(!!last&&compare(n,add(last,exact(1)))===0||compare(n,all_.sums[i])!==0&&compare(n,exact(all_.rows))!==0)
  })
  /** The last amount of the row is the sum of all the rows above. Its quantity says nothing. */
  const ends=(r:Row)=>{const i=amounts.map(c=>!!r.cells[c.index].number).lastIndexOf(true),n=i<0?undefined:r.cells[amounts[i].index].number;return !!n&&n.units!==0n&&all_.rows>0&&compare(n,all_.sums[i])===0}
  /** How many rows stand above each sum. */
  const above:number[]=[],places:number[]=[]
  /** "Goods, , , 380": one word and an amount, without the day, the quantity or the price that the rows of the list have. */
  const bare=(r?:Row)=>!!r&&r.cells.filter(c=>c.text&&label(c.text)).length===1&&!r.cells.some(c=>c.text&&readDays(c.text,'day'))&&columns.some((_,i)=>{
    const own=r.cells[i].text,rows=above.length?kept.slice(0,above[0]):kept
    return (!own||label(own))&&rows.every(k=>k.cells[i].text&&(!own||!label(k.cells[i].text)))
  })
  /** "Netto 100, MwSt 19, Brutto 119": a line below fits with this one. */
  const goesOn=(r:Row,j:number)=>{
    const c=amounts.filter(c=>r.cells[c.index].number).at(-1)!;let run=r.cells[c.index].number!
    for(let k=j+1;k<whole.length&&k<j+8;k++){const n=whole[k].cells[c.index].number;if(!n)return false;if(k>j+1&&compare(n,run)===0)return true;run=add(run,n)}
    return false
  }
  /** "Gesamt, 1455.50" at the end: under any name a sum, when it is exactly what three or more rows give. A small or round number can do that by chance. */
  const crowns=(r:Row,j:number)=>all_.rows>2&&titled(r)&&amounts.every((c,i)=>{const n=r.cells[c.index].number;return !n||compare(n,all_.sums[i])===0})&&(j<whole.length-1?goesOn(r,j):
    amounts.some(c=>{const n=r.cells[c.index].number,one=n&&10n**BigInt(n.scale);return !!n&&!!one&&(n.units%one!==0n?n.units>100n*one:n.units%(10n*one)!==0n&&n.units>1000n*one)}))
  /** "Balance, 800" below 500 and 300. "Debt to the bank" is a row, and so is "300, open" below "200, paid". */
  const rest=(r:Row,title:string)=>all_.rows>1&&openLine.test(title)&&footTitle(title)&&r.cells.filter(c=>c.text).length<3&&titled(r)&&!kept.some(k=>footTitle(titleOf(k)))
  for(const [j,r] of whole.entries()){
    const words=r.cells.filter((c,i)=>c.text&&columns[i].kind!=='number').map(c=>c.text),numbers=amounts.filter(c=>r.cells[c.index].number||c.unsaved.includes(r.id)).length
    // "Total" can stand under "No", among numbers.
    const said=r.cells.filter(c=>c.text&&!c.number).map(c=>c.text),named=said.some(w=>sumWord.test(w)),partly=said.some(w=>sumStart.test(w)),matches=numbers>0&&(adds(r,all_)||adds(r,block))
    const near=numbers>0&&said.length===1&&!r.cells.some(c=>c.days)&&(sumNear.test(said[0])||rest(r,said[0]))&&ends(r)&&!listed(r,whole[j-1])||matches&&adds(r,all_)&&!listed(r,whole[j-1])&&(bare(r)&&(bare(whole[j-1])||bare(whole[j+1]))||said.length===1&&!r.cells.some(c=>c.days)&&crowns(r,j))
    if(numbers&&(named&&(matches||words.length<=2)||partly&&matches||near||!words.length&&matches&&j===whole.length-1&&!listed(r,whole[j-1]))){sums.push(r);above.push(kept.length);places.push(j);block=running()}
    else{kept.push(r);count_(r,all_);count_(r,block)}
  }
  // The column of a second table would be read as values of the first one.
  const second=kept.find((r,j)=>j>0&&amounts.length>1&&amounts.every(c=>r.cells[c.index].text&&c.odd.includes(r.id)))
  // "VAT", "Paid", "Balance due" or "Average" below the list are no part of it: it is read without them.
  if(!list&&!second){
    const like=(r:Row)=>{const s=titleOf(r);return !!s&&!r.cells.some(x=>x.days)&&(footTitle(s)||extraWord.test(s)||sumLine(s))}
    const cells=(r:Row)=>r.cells.filter(c=>c.text).length,plain=kept.filter(r=>!like(r)),usual=(plain.length?plain:kept).map(cells).sort((x,y)=>x-y)[(plain.length||kept.length)>>1],taxed=(r:Row)=>usual<3&&(extraWord.test(titleOf(r))||/(?<!\p{L})(?:tax|מס)(?!\p{L})/iu.test(titleOf(r))),short=(r:Row)=>usual>2&&cells(r)<usual
    const cut=(from:number,how:{late?:boolean,open?:boolean,weak?:boolean}={}):Table|undefined=>{
      const block=whole.slice(from),table=from?buildOne(file,sheet,all.filter(r=>r.id<block[0].id),mark,first,true):undefined
      if(!table?.rows.length||table.gap)return
      const {sums:more,rest,sure}=follow(table,block),ends=block.filter(r=>(sums.includes(r)||more.includes(r))&&!rest.includes(r)),below=block.filter(r=>!ends.includes(r))
      return below.length&&closing(table,below,ends.at(-1)?.id??0,{...how,sure})?{...table,sums:[...table.sums,...ends],below}:undefined
    }
    // After a sum, and with "VAT, , , 68.40" directly above it. In two columns "Tax" and "Shipping" are rows.
    const from=places.flatMap((at,i)=>{
      if(!above[i]||whole.length-at>13)return []
      let x=at;while(x>1&&!sums.includes(whole[x-1])&&like(whole[x-1])&&(usual<3?!taxed(whole[x-1]):short(whole[x-1])))x--
      return [...(x<at?[{x,open:true}]:[]),...(kept.length>above[i]?[{x:at,open:false}]:[])]
    })
    for(const {x,open} of from){const found=cut(x,{open});if(found)return found}
    // "Discount", "Paid" or "Average" directly below the list.
    let x=whole.length;while(x>1&&whole.length-x<12&&(sums.includes(whole[x-1])||like(whole[x-1])&&(usual<3||short(whole[x-1])||evenTitle.test(titleOf(whole[x-1])))))x--
    while(x<whole.length&&!sums.includes(whole[x])&&taxed(whole[x]))x++
    const found=x<whole.length&&!sums.includes(whole[x])?cut(x,{open:true}):undefined;if(found)return found
    // A row that was added below the total is one of the list, "Average" below it is not.
    if(sums.length){
      let x=whole.length;while(x>places[0]+1&&footTitle(titleOf(whole[x-1]))&&!whole[x-1].cells.some(c=>c.days))x--
      const found=x>places[0]+1&&x<whole.length&&whole.length-x<13?cut(x,{late:true}):undefined;if(found)return found
      for(const {x,open} of from){const found=usual<3&&!open?cut(x,{weak:true}):undefined;if(found)return found}
    }
  }
  const table:Table={...place,columns:columns.filter(c=>c.name),rows:kept,sums}
  for(const c of table.columns){const left=new Set(sums.map(r=>r.id));c.odd=c.odd.filter(id=>!left.has(id));c.unsaved=c.unsaved.filter(id=>!left.has(id))}
  if(second)table.gap={why:'tables',row:second.id}
  // Hidden rows are left out by the reader. Only their numbers are missing.
  else if(workbook)for(let j=1;j<kept.length;j++)if(kept[j].id>kept[j-1].id+1&&!sums.some(s=>s.id>kept[j-1].id&&s.id<kept[j].id)){table.gap={why:'rows',from:kept[j-1].id+1,to:kept[j].id-1};break}
  return table
}

export const isTable=(f:Attachment)=>f.format==='xlsx'||!f.format&&/\.(?:csv|tsv)$/iu.test(f.name)
const read=new WeakMap<Attachment,{text:string,tables:Table[]}>()
/** All tables of an attached CSV or Excel file. Empty when nothing in it is a table. */
export function readTables(f:Attachment):Table[]{
  const before=read.get(f)
  if(before?.text===f.text)return before.tables
  let tables:Table[]=[]
  if(f.format==='xlsx'){
    for(const part of f.text.split('\f')){
      if(!part.trim())continue
      const [name,...lines]=part.split('\n'),rows=worksheet(lines)
      if(rows)tables.push(...build(f.name,plainText(name),rows))
    }
  }else if(isTable(f)){
    const found=separated(f.text,f.name),built=found?build(f.name,undefined,found.rows,found.mark):[]
    tables=built.length?built:[{file:f.name,columns:[],rows:[],sums:[],gap:{why:'columns'}}]
  }
  read.set(f,{text:f.text,tables})
  return tables
}
