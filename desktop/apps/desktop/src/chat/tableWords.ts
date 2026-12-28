// What the columns of a table mean, and the words that people use for them, in English and Hebrew.
import {compare,footLines,partSum,plainText,sumWord,type Column,type Exact,type Row,type Table} from './tableRead'

export type Role='total'|'amount'|'net'|'vat'|'price'|'quantity'|'paid'|'date'|'due'|'document'|'currency'|'balance'|
  'supplier'|'customer'|'employee'|'person'|'company'|'category'|'city'|'country'|'item'|'project'|'department'|'method'|'note'
/** Yes and no in a column: which of its texts mean yes, which mean no, and what an empty cell means. */
export type Flag={yes:string[],no:string[],other:string[],empty:'no'|'unknown'}
export type Field={name:string,index:number,kind:Column['kind'],role?:Role,
  /** The different texts of the column, in the order of the table. */
  values:string[],
  /** What stands in this column below the list: "Subtotal", "VAT 18%", "Average". */
  titles?:string[],
  /** Every row has its own value, as with the numbers of invoices. */
  own:boolean,whole:boolean,percent?:boolean,flag?:Flag,
  /** Some number has two digits after the mark, as money has. */
  cents?:boolean,
  /** The largest number. */
  most?:number}
export type Shape={names:string[],fields:Field[],count:number,years:number[],
  /** The day of the newest row. "So far" is a condition when it lies ahead. */
  last?:number,
  /** Below the list stands what is paid or still open. */
  closing?:boolean,
  /** The currency sign of the amounts, when they have one. */
  sign?:string,
  /** Money went out and came in, as in a bank statement: part of the amounts lies below zero. 'unsure': these can be costs or corrections. */
  mixed:boolean|'unsure',
  /** A column that says which rows are income and which are expenses. */
  sides?:{field:Field,out:string[],in:string[]},
  /** Rows that were taken back and have a plus like all others: "Return" beside "Sale", "Credit note" beside "Invoice". Nothing was sold or spent there. good: "Sale" and "Invoice". */
  undone?:{field:Field,values:string[],good:string[]}}

/** Small letters, one kind of quotes and dashes, without vowel points. Abbreviations lose their marks: מע״מ and מעמ are the same. */
export const tidy=(s:string)=>plainText(s).toLowerCase().replace(/[\u0591-\u05bd\u05bf-\u05c7]/gu,'').replace(/[’‘`´׳]/gu,"'").replace(/[“”„״«»]/gu,'"').replace(/[–—−־‐‑]/gu,'-')
  .replace(/(?<=[א-ת])["']+(?=[א-ת])/gu,'').replace(/(?<=[א-ת])'(?![א-ת])/gu,'').replace(/(?<=\p{L})\.(?=\p{L}\.)|(?<=\.\p{L})\.(?!\p{L})/gu,'')
export const words=(s:string):string[]=>tidy(s).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)??[]

const vat='(?:vat|tax|gst|מעמ|מס)'
const roles:[Role,string][]=[
  ['net','(?:(?:total|sum|amount|price|value) )?net(?: (?:amount|total|price|value|sum))?|sub ?-?total|.*\\b(?:before|excl(?:uding|\\.)?|without|ex\\.?|w/o)[ -]'+vat+'.*|(?:סכום |סך |מחיר )?נטו|.*(?:לפני|ללא|בלי|לא כולל|טרום) ?ה?'+vat+'.*'],
  ['total','(?:grand |invoice |order |line )?total(?: (?:amount|price|sum|value|cost|due))?|gross(?: (?:amount|total|price))?|amount (?:due|payable)|to pay|.*\\b(?:incl(?:uding|\\.)?|with|inc\\.?)[ -]'+vat+'.*|(?:סכום |מחיר )?(?:סך ?ה?כו?ל|סהכ|ברוטו)(?: לתשלום| כולל)?|סך|(?:סכום|מחיר) (?:כולל|סופי)|(?:סכום |סהכ )?לתשלום|.*כולל ?ה?'+vat+'.*'],
  ['vat','(?:amount )?'+vat+'(?: ?\\(?(?:amount|\\d+(?:\\.\\d+)? ?%)\\)?)?|sales tax|(?:סכום |סך )?ה?מעמ(?: ?\\(?\\d+(?:\\.\\d+)? ?%\\)?)?'],
  ['balance','(?:account |running |closing |current |new )?balance|running total|cumulative(?: .+)?|יתרה(?: .+)?|(?:.+ )?מצטבר(?:ת)?'],
  ['price','(?:unit |item )?price(?: per unit| each)?|unit cost|rate|מחיר(?: ליחידה| יחידה)?|תעריף'],
  ['quantity','quantity|qty\\.?|units?|pieces|pcs\\.?|(?:in )?stock|on hand|inventory|כמות|יחידות|מספר יחידות|ב?מלאי'],
  ['due','due(?: date)?|date due|payment due|deadline|(?:תאריך |מועד )?(?:פירעון|פרעון)|לתשלום עד|מועד (?:אחרון )?לתשלום'],
  ['paid','(?:paid amount|amount paid|already paid)(?: so far)?|(?:סכום )?ששולם(?: עד כה)?|סכום ששולם(?: עד כה)?|(?:is |already )?(?:paid|payed|settled)(?: ?\\?| ?\\(?(?:yes/no|y/n)\\)?| on| date| at)?|(?:payment )?(?:status|state)|payment(?: date)?|date paid|(?:האם )?(?:שולם|שולמה|נפרע)(?: ?\\?| ב?תאריך)?|(?:סטטוס|מצב)(?: ה?תשלום)?|(?:תאריך )?תשלום'],
  ['date','(?:(?:invoice|order|document|booking|transaction|posting|sale|purchase|expense) )?date(?: of .+)?|day|month|year|תאריך(?: .+)?|יום|חודש|שנה'],
  ['amount','(?:(?:invoice|order|sale|expense|payment|transaction) )?amount|value|costs?|sum|charge|expense|price total|revenue|sales?|income|(?:סכום|ערך|עלות|חיוב|הוצאה|הכנסה)(?: ה?(?:חשבונית|הזמנה|עסקה|הוצאה|מכירה))?'],
  // The same names as in the data program (scripts/data_sql.py).
  ['currency','currency(?: code)?|ccy|(?:קוד )?מטבע'],
  ['supplier','(?:supplier|vendor|provider|creditor|payee)(?: name)?|(?:שם )?ה?ספק'],
  ['customer','(?:customer|client|buyer|debtor)(?: name)?|(?:שם )?ה?(?:לקוח|לקוחה|קונה)'],
  ['employee','(?:employee|worker|staff|colleague|sales ?person|agent)(?: name)?|(?:שם )?ה?(?:עובד|עובדת|עובד/ת|סוכן)'],
  ['company','(?:company|firm|business|organi[sz]ation)(?: name)?|(?:שם )?ה?(?:חברה|עסק|בית עסק)'],
  ['person','(?:(?:full|first|last) )?name|person|who|member|contact|שם(?: מלא)?|איש קשר|אדם'],
  ['category','(?:expense |product )?(?:category|type|kind|group)|קטגוריה|סוג(?: .+)?'],
  ['city','city|town|place|location|branch|עיר|יישוב|ישוב|מקום|סניף'],
  ['country','country|region|state|ארץ|מדינה|אזור'],
  ['item','(?:item|product|article|goods|service)(?: name)?|(?:שם )?ה?(?:פריט|מוצר|שירות)'],
  ['project','project|פרויקט|פרוייקט'],
  ['department','department|team|dept\\.?|מחלקה|צוות'],
  ['method','(?:payment )?method|paid (?:by|with)|אמצעי תשלום|אופן (?:ה)?תשלום'],
  ['document','(?:(?:invoice|order|document|receipt|bill|item|row|sale|customer|supplier|account|ref(?:erence)?)[ .]*)?(?:no|nr|number|num|id|code|#|ref(?:erence)?)\\.?|#|(?:invoice|order|document|receipt|bill|credit note|voucher)|(?:מספר|מס|קוד|אסמכתא)(?: .+)?|חשבונית|הזמנה|מסמך|קבלה|חשבון|תעודה'],
  ['note','notes?|comments?|remarks?|description|details|text|memo|הער(?:ה|ות)|תיאור|תאור|פירוט|פרטים'],
]
const rolePatterns=roles.map(([role,p])=>[role,new RegExp('^(?:'+p+')$','iu')] as const)
export const roleOf=(name:string):Role|undefined=>{const s=tidy(name).replace(/["':]/gu,'').replace(/[_/]+/gu,' ').replace(/\s*[([](?:ils|nis|usd|eur|gbp|₪|\$|€|£|שח|שקל(?:ים)?)[)\]]$/iu,'').trim();return rolePatterns.find(([,p])=>p.test(s))?.[0]}

// Yes and no, paid and open.
const yes=/^(?:yes|y|true|1|x|v|ok|✓|✔|✅|☑|כן|אמת|נכון|וי)$/iu,no=/^(?:no|n|false|0|✗|✘|❌|☐|לא|שקר)$/iu
const settled=/^(?:(?:fully |already )?(?:paid|payed)(?: in full)?|settled|שולמ?ם?(?:ה|ו)?|שולם במלואו|נפרע(?:ה|ו)?)$/iu
const unsettled=/^(?:open|unpaid|not (?:yet )?paid|outstanding|(?:payment )?pending|due|overdue|late|פתוח(?:ה)?|(?:עוד |עדיין )?לא (?:שולם|שולמה|נפרע)|טרם (?:שולם|שולמה|נפרע)|ממתינ?ן?(?:ה)?(?: לתשלום)?|לתשלום|בפיגור|באיחור|חוב)$/iu
export function flagOf(name:string,kind:Column['kind'],values:string[],empties:number,paid:boolean):Flag|undefined{
  const filled=values.filter(v=>v)
  if(!filled.length)return
  if(paid&&kind==='date')return {yes:filled,no:[],other:[],empty:'no'}
  const opposite=/^(?:unpaid|open|outstanding|not paid|לא שולם|פתוח)\??$/iu.test(tidy(name))
  // "x" marks a row. Next to a tick it means no.
  const crossed=filled.some(v=>/^(?:v|✓|✔|✅|☑|וי)$/iu.test(tidy(v)))
  const is=(p:RegExp,q:RegExp)=>filled.filter(v=>p.test(tidy(v))&&!(crossed&&/^x$/iu.test(tidy(v)))||(paid||opposite)&&q.test(tidy(v)))
  const a=is(yes,settled),b=[...is(no,unsettled),...(crossed?filled.filter(v=>/^x$/iu.test(tidy(v))):[])].filter(v=>!a.includes(v)),other=filled.filter(v=>!a.includes(v)&&!b.includes(v))
  if(!a.length&&!b.length||kind==='number'&&other.length||!paid&&!opposite&&(other.length||!b.length&&(!empties||a.length>1)))return
  // Only one mark: "x" or nothing. With both marks an empty cell says nothing.
  const empty=empties&&!b.length&&!other.length?'no':'unknown'
  return opposite?{yes:b,no:a,other,empty:'unknown'}:{yes:a,no:b,other,empty}
}

const simply=/^(?:open|unpaid|not (?:yet )?paid|outstanding|due|פתוח(?:ה)?|(?:עוד |עדיין )?לא (?:שולם|שולמה|נפרע)|טרם (?:שולם|שולמה|נפרע)|לתשלום|חוב)$/iu
/** What a column with paid and open says besides: "Overdue", "Cancelled", "Partly paid". These are names, and not only "not paid". */
export const states=(f:Field):string[]=>f.flag&&f.kind==='text'?f.values.filter(v=>{const s=tidy(v);return /\p{L}{3}/u.test(s)&&![yes,no,settled,simply].some(p=>p.test(s))}):[]

// A minus that gives money back. "Discount Bank", a loan that is paid back and expenses of an employee are none.
const givenBack=/(?<!\p{L})(?:credit (?:notes?|memos?)|refund(?:s|ed)?|returned|reversal|storno|corrections?|rebates?|discounts?(?! bank))(?!\p{L})|^(?:credits?|returns?)$|^(?:cn|cr)[- ]?\d|זיכוי|(?<!\p{L})ה?(?:הנחה|סטורנו|החזר(?! ה?(?:הלווא|הוצא|חוב|משכנת))|ביטול ה?(?:עסק|חשבונית|הזמנ|מכיר))/iu
const bill=/invoice|order|חשבונית|הזמנה/iu,called=/expens|costs?(?!\p{L})|spending|הוצאות|הוצאה|עלו(?:ת|יות)/iu,earned=/incom|revenue|sales?(?!\p{L})|הכנס|מכיר/iu
const book=/(?<!\p{L})(?:bank|cash|statement)(?!\p{L})|(?<!\p{L})ה?(?:בנק|קופה|תזרים|תנועות|עוש)(?!\p{L})/iu
const partner=(f:Field)=>['customer','supplier','company'].includes(f.role!)
/** The columns that say what a row below zero is, the names first. */
export const sayers=(fields:Field[])=>{
  const rank=(f:Field)=>partner(f)?0:f.role==='item'?1:['person','employee'].includes(f.role!)?2:f.flag||['document','paid'].includes(f.role!)?4:3
  return fields.filter(f=>f.kind==='text'&&f.role!=='currency').sort((a,b)=>rank(a)-rank(b))
}
/** Columns in which a credit note has the same text as the invoice before it. few: less than a quarter of the rows lies below zero. */
export const repeats=(f:Field,fields:Field[],few:boolean)=>partner(f)||f.role==='item'||!f.flag&&!['document','paid'].includes(f.role!)&&(few||['person','employee'].includes(f.role!)&&fields.some(x=>bill.test(x.name)))
/** Money went out and came in, as in a bank statement. The rows say it, and not how many they are: a minus is a credit note when the row says so,
 *  or when its customer, supplier or item has at least as much above zero. rows: those below zero, or some of them, with their texts in the columns of sayers. */
export function twoWays(fields:Field[],titles:string[],rows:string[][],below:number,all:number,covered:(f:Field,text:string)=>boolean):Shape['mixed']{
  if(!below||below>=all)return false
  // In a list of invoices "Balance" is what is open, elsewhere it moves with every row.
  const bills=fields.some(f=>bill.test(f.name))
  if(!bills&&fields.some(f=>f.role==='balance'))return true
  const from=sayers(fields),few=below*4<all,says=(p:RegExp)=>titles.some(n=>p.test(tidy(n))),moves=says(book)||says(called)&&says(earned)
  // A few in a list of expenses, of sales or of invoices, or with the name of a customer, are corrections.
  if(few&&!moves&&(says(called)||says(earned)||says(bill)))return false
  if(!from.some(f=>!f.flag&&!['document','paid'].includes(f.role!))){
    const listed=bills||fields.some(f=>f.flag)
    return below*(listed?2:4)>=all||!listed&&(moves||'unsure')
  }
  const costs=rows.filter(r=>!r.some((text,i)=>text&&(givenBack.test(tidy(text))||few&&partner(from[i])||repeats(from[i],fields,few)&&covered(from[i],text))))
  // A cost without the name of a customer is sure. A cash book holds refunds too.
  const most=costs.length*2>rows.length,some=costs.length>0&&costs.filter(r=>!r.some((text,i)=>text&&partner(from[i]))).length*4>=rows.length
  // "Rent, -700" among many payments and "Adjustment, -20" among many costs look the same, unless something else says what they are.
  return (most||some)&&(moves||most&&!few||from.some(partner)||'unsure')
}
const shapes=new WeakMap<Table,Shape>()
export const cellText=(r:Row,index:number)=>r.cells[index]?.text??''
export function shapeOf(t:Table):Shape{
  const before=shapes.get(t)
  if(before)return before
  const fields:Field[]=t.columns.map(c=>{
    const texts=t.rows.map(r=>cellText(r,c.index)),values=[...new Set(texts.filter(v=>v))],role=roleOf(c.name),filled=texts.filter(v=>v).length
    const whole=c.kind==='number'&&t.rows.every(r=>!r.cells[c.index].number||r.cells[c.index].number!.scale===0)
    return {name:c.name,index:c.index,kind:c.kind,role,values,own:filled>1&&values.length>=filled*.8,whole,percent:c.percent,cents:c.kind==='number'&&c.digits>1,
      most:c.kind==='number'?t.rows.reduce((m,r)=>{const n=r.cells[c.index].number;return n?Math.max(m,Math.abs(Number(n.units)/10**n.scale)):m},0):undefined,
      flag:flagOf(c.name,c.kind,values,texts.length-filled,role==='paid')}
  })
  // "Balance due" below the list is a name too, under "Item" as under "Date" or "No". "Paid" is none: no row of the list is "Paid", and "not paid" does not mean all the others.
  const lines=footLines(t),plainly=(v:string)=>tidy(v).replace(/^(?:still|already|total|amount|sum|עוד|עדיין|כבר|סהכ|סך|סכום) | (?:so far|already|עד כה|כבר)$/giu,'')
  for(const f of lines.length?fields:[]){
    const under=lines.filter(r=>!r.cells[f.index].days&&!r.cells[f.index].number).map(r=>cellText(r,f.index)).filter(v=>v&&(!sumWord.test(v)||partSum.test(v))&&![settled,unsettled].some(p=>p.test(plainly(v))))
    if(under.length)f.titles=[...new Set(under)]
  }
  const main=mainAmount({names:[],fields,count:t.rows.length,years:[],mixed:false}),signed=main?t.rows.filter(r=>r.cells[main.index].number):[],size=(r:Row)=>r.cells[main!.index].number!
  const below=signed.filter(r=>size(r).units<0n),years=new Set<number>()
  // The smallest and the largest amount for every text of a column.
  const ends=new Map<number,Map<string,[Exact,Exact]>>()
  const covered=(f:Field,text:string)=>{
    const own=ends.get(f.index)??new Map<string,[Exact,Exact]>()
    if(!own.size)for(const r of signed){
      const key=cellText(r,f.index),n=size(r),[low,high]=own.get(key)??[n,n]
      own.set(key,[compare(n,low)<0?n:low,compare(n,high)>0?n:high])
    }
    ends.set(f.index,own)
    const [low,high]=own.get(text)!
    return compare(high,{...low,units:-low.units})>=0
  }
  const day=t.columns.find(c=>c.kind==='date'&&roleOf(c.name)==='date')??t.columns.find(c=>c.kind==='date')
  if(day)for(const r of t.rows){const d=r.cells[day.index].days;if(d)years.add(Math.floor(d.from/10000)).add(Math.floor(d.to/10000))}
  const titles=[t.file.replace(/\.[a-z]+$/iu,''),t.sheet??''].filter(s=>s)
  const shape:Shape={sign:main&&t.columns.find(c=>c.index===main.index)?.sign,names:titles,fields,count:t.rows.length,years:[...years].sort(),mixed:twoWays(fields,[...titles,main?.name??''],below.map(r=>sayers(fields).map(f=>cellText(r,f.index))),below.length,signed.length,covered),sides:sidesOf(fields)}
  if(!below.length)shape.undone=undoneOf(fields)
  const at=mainDate(shape);if(at)shape.last=t.rows.reduce((last,r)=>Math.max(last,r.cells[at.index].days?.from??0),0)||undefined
  const said=lines.map(r=>tidy(r.cells.map(c=>c.text).join(' ')))
  if(said.some(s=>(said.some(x=>/budget|target|תקציב|יעד/u.test(x))?settledLine:closingLine).test(s)))shape.closing=true
  shapes.set(t,shape)
  return shape
}
const settledLine=/(?<!\p{L})(?:paid|unpaid|prepaid|payments?|received|deposit|advance|due|owed|owing|outstanding|ש?שול(?:ם|מו|מה)|תשלום|תשלומים|לתשלום|מקדמה|התקבל\p{L}{0,2}|קיבלנו|חוב)(?!\p{L})/u,closingLine=new RegExp(settledLine.source+'|(?<!\\p{L})(?:open|balance|remaining|remains|remainder|rest|left|יתר[הת]?|נותר|נשאר|פתוח)(?!\\p{L})','u')
const goes=/^(?:expenses?|costs?|debit|out|outgoing|withdrawals?|spending|הוצא(?:ה|ות)|חובה|יציאה|משיכה)$/iu,comes=/^(?:incomes?|revenues?|credit|in|incoming|deposits?|הכנס(?:ה|ות)|זכות|כניסה|הפקדה)$/iu
export function sidesOf(fields:Field[]):Shape['sides']{
  for(const field of fields)if(field.kind==='text'&&!field.flag){
    const out=field.values.filter(v=>goes.test(tidy(v))),come=field.values.filter(v=>comes.test(tidy(v)))
    if(out.length&&come.length)return {field,out,in:come}
  }
}
const givenAway=/^(?:(?:partial |full |customer )?refunds?|refunded|credit (?:notes?|memos?|invoices?)|(?:חשבונית |הודעת )?זיכוי|החזר(?:ה|ות|ים)?|הוחזרה?)$/iu
const off=/^(?:(?:sales? |customer )?returns?|returned|cancell?ed|cancellations?|void(?:ed)?|reversed|reversals?|failed|declined|בוטלה?|מבוטלת?|ביטול)$/iu
const done=/^(?:sales?|sold|(?:tax )?invoices?(?: ?\/ ?receipts?)?|orders?|purchases?|receipts?|bills?|charges?|payments?|paid|completed?|confirmed|fulfilled|delivered|shipped|מכיר(?:ה|ות)|חשבוניו?ת(?: מס)?(?: ?[/-]? ?קבלה)?|הזמנה|קבלה|קניי?ה|רכישה|עסקה|שולמ?ם?ה?|הושלמ?ם?ה?|סופקה?|נשלחה?|נמסרה?)$/iu
/** The columns that can say what kind of row it is. */
export const saysKind=(f:Field)=>f.kind==='text'&&(!f.role||['category','document','paid'].includes(f.role))
/** "Return" beside "One way" is a ticket, and the fee of a "Cancelled" beside "Active" was paid. These count only beside a sale. */
export function undoneOf(fields:Field[]):Shape['undone']{
  for(const field of fields.filter(saysKind)){
    const good=field.values.filter(v=>done.test(tidy(v))),values=field.values.filter(v=>givenAway.test(tidy(v))||good.length>0&&off.test(tidy(v)))
    if(values.length&&values.length<field.values.length)return {field,values,good}
  }
}

/** A number that names a row, as 1008 in "order 1008". Nobody adds these up. */
export const names=(f:Field)=>f.kind==='number'&&f.whole&&(f.role==='document'||!f.role&&f.own&&/(?:^|[ _-])(?:id|no|nr|num|number|code|index|#|מס|מספר|קוד)\.?$/iu.test(tidy(f.name)))
const counts=(f:Field)=>f.kind==='number'&&!names(f)&&!f.flag&&f.role!=='date'
export const amounts=(s:Shape)=>s.fields.filter(counts)
/** What a column says when it holds no money: "Rating", "Pages", "Delivery days". In English the last word says it, in Hebrew the first one. */
const measured=/(?:^|[ _-])(?:ratings?|scores?|stars?|points?|grades?|marks?|rank(?:ing)?|levels?|ages?|years?|vintage|rooms?|bedrooms?|bathrooms?|beds|floors?|stor(?:ey|ie)s|pages?|words|weight|height|width|length|depth|size|volume|capacity|area|m2|m²|sqm|sq ?ft|cm|mm|distance|commute|kms?|kilomet(?:er|re)s?|miles|mileage|duration|time|minutes?|mins?|seconds?|stops|doors|gears|calories|kcal|temperature|speed|power|watts?|memory|storage|gb|warranty|votes|views|clicks|likes|downloads|reviews|goals|assists|population|residents|inhabitants|employees)$|^(?:דירוג|ציון|כוכבים|נקודות|דרגה|גיל|שנת|שנים|חדרי|חדרים|קומה|קומות|עמודים|מילים|משקל|גובה|רוחב|אורך|עומק|גודל|נפח|שטח|מרחק|קמ|קילומטרים?|קילומטראז'?|נסועה|משך|זמן|דקות|שניות|עצירות|דלתות|הילוכים|קלוריות|טמפרטורה|מהירות|הספק|זיכרון|אחריות|קולות|צפיות|לחיצות|לייקים|הורדות|ביקורות|שערים|תושבים|אוכלוסייה|עובדים)(?= |$)/iu
/** A price can be for one of these, and then the sum of the prices says nothing. */
const counted=/(?:^|[ _-])(?:hours?|hrs|days?|nights?|weeks?|months?|guests?|people|persons|participants|attendees|visitors|passengers|players|members|students|customers|seats|tickets|shares|copies|lessons|sessions|visits|trips|rides|kwh|lit(?:er|re)s?|kg|kilos?|kilograms?|grams?|tons?|stock|inventory|count)$|^(?:number|no\.?|count|#) of |^(?:שעות(?! נוספות)|ימי|ימים|לילות|שבועות|חודשים|אורחים|אנשים|משתתפים|מבקרים|נוסעים|שחקנים|חברים|תלמידים|סטודנטים|לקוחות|מקומות|כרטיסים|מניות|עותקים|שיעורים|מפגשים|ביקורים|קוטש|ליטר(?:ים)?|קילו(?:גרם)?|קג|גרם|טון|מלאי)(?= |$)/iu
/** Comes on top of an amount or is taken off, and is never the whole. "Fee" alone can be the amount, "Late fee" can not. */
const besides=/[ _-](?:fees?|charges?|commissions?)$|(?:^|[ _-])(?:shipping|delivery|postage|freight|handling|discounts?|rebates?|refunds?|tips?|gratuity|interest|fines?|penalt(?:y|ies)|surcharges?|deposits?|extras?|bonus(?:es)?|insurance|customs|duty|tolls?|budget|limit)$|^(?:עמלת|דמי|משלוח|הנחה|הנחת|החזר|טיפ|ריבית|קנס|תוספת|היטל|פיקדון|בונוס|ביטוח|מכס|אגרה|תקציב)(?= |$)/iu
/** What one of many costs: "Unit price", "Price per guest", "Hourly rate". */
const each=/(?<!\p{L})(?:per(?! (?:week|month|quarter|year|annum)(?!\p{L}))|each|unit|rate|apiece|(?:hourly|daily|nightly) (?:pay|wages?|price|fee|costs?|charge))(?!\p{L})|(?<!\p{L})(?:יחידה|תעריף|ל(?:שעה|יום|לילה|יחידה|אורח|אדם|איש|משתתף|נפש|סועד|ילד|מטר|מר|קמ|קילו(?:גרם)?|קג|ליטר|פריט|דקה|שיעור|מפגש|כרטיס|עמוד|מילה|מניה|חדר|תלמיד|עובד))(?!\p{L})/iu
/** What came in and what went out, side by side: "Income" and "Expenses", "Sales" and "Cost", "Debit" and "Credit". */
const sideBySide:[RegExp,RegExp][]=[
  [/^(?:total |net |gross )?(?:incomes?|revenues?|earnings?|earned|sales|turnover|takings|receipts|in|incoming|inflow|money in|paid in)$|^(?:הכנס(?:ה|ות)|מכירות|פדיון|תקבולים|כניס(?:ה|ות)|נכנס)$/iu,/^(?:total )?(?:expenses?|expenditures?|spent|spending|costs?|outgoings?|out|outflow|money out|paid out)$|^(?:הוצא(?:ה|ות)|עלות|עלויות|יציא(?:ה|ות)|יצא)$/iu],
  [/^credits?$|^זכות$/iu,/^debits?$|^חובה$/iu],[/^deposits?$|^הפקד(?:ה|ות)$/iu,/^withdrawals?$|^משיכ(?:ה|ות)$/iu]]
export function flows(s:Shape):{in:Field,out:Field}|undefined{
  const all=amounts(s).filter(f=>!f.percent),pick=(p:(f:Field)=>boolean)=>{const l=all.filter(p);return l.length===1?l[0]:undefined}
  for(const [i,o] of [...sideBySide.map(l=>l.map(p=>(f:Field)=>p.test(tidy(f.name)))),[cameIn,wentOut]]){const come=pick(i),go=pick(o);if(come&&go&&come!==go)return {in:come,out:go}}
}
/** "Income", "Sales": nobody spent it, and beside "Rent" and "Food" it is not the total. "Expenses" says nothing about what was earned. */
export const cameIn=(f:Field)=>/(?:^|(?<!(?:costs?|expenses?) of(?: \p{L}+)?)[ _-])(?:incomes?|revenues?|earnings?|earned|sales|turnover|takings)$|^(?:(?:amount |cash |money |total )?(?:received|collected)|sold for|selling price|receipts|in|incoming|inflow|(?:cash|money|paid) in)$|^(?:סך (?:כל )?)?ה?(?:הכנס(?:ה|ות)|מכירות|פדיון|תקבולים|כניס(?:ה|ות)|נכנס)(?= |$)/iu.test(tidy(f.name))
/** What a person can earn. "Sales" is not. */
export const incomes=(f:Field)=>/(?:incomes?|earnings|salary|salaries)$|^הכנס/iu.test(tidy(f.name))
/** A shop, a product or a month earns what it sells, and a person does not. */
export const sells=(f:Field)=>['category','city','country','item','project','department'].includes(f.role!)||/(?:^|[ _-])(?:shops?|stores?|branch(?:es)?|regions?|areas?|channels?|markets?|sites?|locations?|places?|restaurants?|hotels?|flats?|apartments?|property|properties|houses?|buildings?|machines?|brands?|models?|types?|sources?|events?|days?|weeks?|months?|quarters?|years?|seasons?)$|^(?:חנות|סניף|אזור|ערוץ|אתר|מקום|מסעדה|מלון|דירה|נכס|בית|מותג|דגם|סוג|מקור|אירוע|יום|שבוע|חודש|רבעון|שנה|עונה)$/iu.test(tidy(f.name))
export const wentOut=(f:Field)=>/(?:^|[ _-])(?:expenses?|expenditures?|spent|spending|outgoings?|outflow)$|^(?:money|cash|paid) out$|^(?:סך (?:כל )?)?ה?(?:הוצא(?:ה|ות)|יציא(?:ה|ות)|יצא)(?= |$)/iu.test(tidy(f.name))
const is=(p:RegExp)=>(f:Field)=>p.test(tidy(f.name).replace(/\s*[([][^)\]]*[)\]]$/u,''))
/** Nobody calls costs or income like this. */
const never=/(?:^|[ _-])(?:ratings?|scores?|stars?|points?|grades?|rank(?:ing)?|ages?|years?|vintage|weight|height|width|length|depth|size|capacity|area|m2|m²|sqm|sq ?ft|cm|mm|distance|duration|minutes?|mins?|seconds?|temperature|speed|watts?|gb|kwh|calories|kcal|hours?|hrs|days?|nights?|weeks?|months?|population|residents|inhabitants|lit(?:er|re)s?|kg|kilos?|kilograms?|grams?|tons?|count|votes|views|clicks|likes|goals|assists)$|^(?:number|no\.?|count|#) of |^(?:דירוג|ציון|כוכבים|נקודות|דרגה|גיל|שנת|שנים|משקל|גובה|רוחב|אורך|עומק|גודל|נפח|שטח|מרחק|משך|דקות|שניות|טמפרטורה|מהירות|קוטש|קלוריות|שעות|ימי|ימים|לילות|שבועות|חודשים|תושבים|אוכלוסייה|ליטר(?:ים)?|קילו(?:גרם)?|קג|גרם|טון|קולות|צפיות|לחיצות|לייקים|שערים)(?= |$)/iu
/** What people write beside "Sales" to compare it, or as a share of it. */
const partOf=/(?:^|[ _-])(?:commissions?|profits?|margins?|targets?|quotas?|goals?|plan(?:ned)?|forecast|budget|last year|previous year)$/iu
/** An extra beside a price, and a cost of its own beside an income. */
const alone=/(?:^|[ _-])(?:insurance|interest|fines?|tolls?|fees?|charges?|surcharges?|penalt(?:y|ies)|postage|shipping|delivery|freight|handling|customs|duty)$|^(?:ביטוח|ריבית|קנס|עמלת|דמי|משלוח|מכס|אגרה|היטל)(?= |$)/iu
const earns=/^(?:total |net |gross )?(?:revenues?|incomes?|sales|turnover|takings|earnings|salary|salaries|fees?|fares?)$|^(?:הכנס(?:ה|ות)|מכירות|פדיון|משכורת|שכר טרחה)$/iu
/** "Power", "Tickets" and "Rooms" can be things and costs, so their numbers decide. Things are whole numbers beside cents, or a few beside hundreds. */
export const twofold=(f:Field)=>f.kind==='number'&&!is(never)(f)&&(is(measured)(f)||is(counted)(f))
const unsure=(all:Field[])=>(f:Field):boolean=>{
  if(!twofold(f))return false
  if(f.cents)return true
  const few=(x:Field)=>x.most!==undefined&&x.most<=31,others=all.filter(x=>x!==f&&!is(measured)(x)&&!is(counted)(x)&&x.role!=='quantity')
  return !others.some(x=>x.role==='price'||is(each)(x)||x.cents||is(earns)(x))&&!(few(f)&&!others.some(few))
}
/** Columns that can be added up one by one. The sum of "Rate" or "Rating" says nothing. */
export const addable=(s:Shape):Field[]=>{const all=amounts(s).filter(f=>!f.percent),own=all.filter(f=>(!is(measured)(f)||unsure(all)(f))&&!is(each)(f));return own.length?own:all}
/** The amounts of a table. main: what people mean without naming a column, nothing when the table leaves it open: the sum of "Price" is the total
 * beside "Rating", but not beside "Shipping" or "Nights". maybe: those that a person can mean then. */
function amountsOf(s:Shape):{main?:Field,maybe:Field[]}{
  const all=amounts(s).filter(f=>!f.percent),only=(l:Field[])=>l.length===1?{main:l[0],maybe:l}:{maybe:l},two=flows(s)
  const thing=(f:Field)=>(is(measured)(f)||is(counted)(f))&&!unsure(all)(f)
  // "Sales" beside "Commission" or "Target" is the amount, beside "Rent" it is one of several. Whole numbers beside cents, as "Orders", are no money.
  const parted=(l:Field[])=>l.length===1&&cameIn(l[0])&&all.some(f=>f!==l[0]&&!(l[0].cents&&!f.cents)&&!['vat','quantity','price','balance'].includes(f.role??'')&&!thing(f)&&(is(alone)(f)||![each,besides,partOf].some(p=>is(p)(f))))
  for(const role of ['total','amount'] as const){const found=all.filter(f=>f.role===role);if(found.length&&(role==='total'?!two||found.length>1||![two.in,two.out].includes(found[0]):!two&&!parted(found)))return only(found)}
  if(two)return {maybe:[two.in,two.out]}
  const prices=all.filter(f=>f.role==='price'&&!is(each)(f)),one=all.some(is(each))
  // "Unit price" or "Price per guest", and then "Price": the second one is the amount.
  if(prices.length===1&&one)return only(prices)
  const rest=all.filter(f=>!['vat','quantity','price','balance'].includes(f.role??'')&&!is(each)(f)),money=rest.filter(f=>!is(measured)(f)&&!is(counted)(f)),left=all.filter(f=>f.role!=='vat')
  if(left.length===1)return only(left)
  const doubt=all.filter(unsure(all))
  if(doubt.length)return {maybe:[...prices,...money.filter(f=>!is(besides)(f)),...doubt]}
  if(!prices.length&&!one)return money.length?only(money):only(rest)
  const pieces=all.some(f=>f.role==='quantity'||is(counted)(f))
  if(money.length===1&&!is(besides)(money[0])&&(pieces||!prices.length))return only(money)
  const open=pieces||all.some(f=>f.role==='balance')?[]:prices
  return money.length?{maybe:[...open,...money.filter(f=>!is(besides)(f))]}:only(open)
}
export const mainAmount=(s:Shape):Field|undefined=>amountsOf(s).main
/** When no column is the total: those that a person can mean. "Late fee" and "Rating" are none of them. */
export const maybeAmounts=(s:Shape):Field[]=>amountsOf(s).maybe
export function mainDate(s:Shape):Field|undefined{
  const all=s.fields.filter(f=>f.kind==='date'),plain=all.filter(f=>f.role==='date')
  return plain.length?plain.length===1?plain[0]:plain.find(f=>/^(?:date|תאריך)$/iu.test(tidy(f.name))):all.length===1&&all[0].role!=='due'&&all[0].role!=='paid'?all[0]:undefined
}
/** The column that says what is paid. */
export const payment=(s:Shape):Field|undefined=>{const all=s.fields.filter(f=>f.flag&&(f.role==='paid'||/^(?:unpaid|open|outstanding|not paid|לא שולם|פתוח)\??$/iu.test(tidy(f.name))));return all.length===1?all[0]:all.find(f=>/^(?:paid|שולם)\??$/iu.test(tidy(f.name)))}
/** The column with the number of the document, by which a person finds a row. */
export const rowName=(s:Shape):Field|undefined=>s.fields.find(f=>f.role==='document'&&f.own)??s.fields.find(f=>names(f)&&f.own)
export const parties:Role[]=['supplier','customer','employee','person','company']
export const party=(s:Shape):Field|undefined=>{const all=s.fields.filter(f=>f.kind==='text'&&parties.includes(f.role!));return all.length===1?all[0]:undefined}

// Words for columns in a question. The first word of each pair is one thing, the second one many.
export const nouns:[Role,string,string][]=[
  ['supplier','supplier|vendor|provider|creditor|ספק|ספקית','suppliers|vendors|providers|creditors|ספקים'],
  ['customer','customer|client|buyer|debtor|לקוח|לקוחה|קונה','customers|clients|buyers|debtors|לקוחות|קונים'],
  ['employee','employee|worker|colleague|sales ?person|עובד|עובדת|סוכן','employees|workers|colleagues|staff|עובדים|סוכנים'],
  ['company','company|firm|business|חברה|עסק','companies|firms|businesses|חברות|עסקים'],
  ['person','person|name|שם|אדם|איש','persons|people|names|שמות|אנשים'],
  ['category','category|type|kind|קטגוריה|קטגורית|סוג','categories|types|kinds|קטגוריות|סוגים'],
  ['city','city|town|place|location|branch|עיר|יישוב|מקום|סניף','cities|towns|places|locations|branches|ערים|יישובים|מקומות|סניפים'],
  ['country','country|region|ארץ|מדינה|אזור','countries|regions|ארצות|מדינות|אזורים'],
  ['item','item|product|article|פריט|מוצר','items|products|articles|פריטים|מוצרים'],
  ['project','project|פרויקט|פרוייקט','projects|פרויקטים|פרוייקטים'],
  ['department','department|team|מחלקה|צוות','departments|teams|מחלקות|צוותים'],
  ['method','payment method|אמצעי תשלום|אופן התשלום','payment methods|אמצעי התשלום'],
  ['price','unit price|price|מחיר|תעריף','unit prices|prices|מחירים|תעריפים'],
  ['quantity','quantity|כמות','quantities|units|pieces|כמויות|יחידות'],
  ['balance','balance|יתרה','balances|יתרות'],
  ['net','net(?: (?:amount|total|price|sum))?|subtotal|(?:סכום )?ה?נטו','net amounts|סכומי נטו'],
  ['vat','(?:sales )?tax|vat|gst|מעמ|מס','taxes'],
  ['due','due date|(?:תאריך|מועד) ה?(?:פירעון|פרעון)','due dates'],
  ['currency','currency|מטבע','currencies|מטבעות'],
]
/** One row of the table, or many. */
export const rowNouns:[string,string]=[
  'invoice|bill|receipt|order|sale|purchase|expense|transaction|booking|entry|row|line|record|document|charge|delivery|position|חשבונית|קבלה|הזמנה|מכירה|קנייה|קניה|רכישה|הוצאה|עסקה|תנועה|פעולה|שורה|רשומה|מסמך|חיוב|משלוח',
  'invoices|bills|receipts|orders|sales|purchases|expenses|transactions|bookings|entries|rows|lines|records|documents|charges|deliveries|positions|חשבוניות|קבלות|הזמנות|מכירות|קניות|רכישות|הוצאות|עסקאות|עסקות|תנועות|פעולות|שורות|רשומות|מסמכים|חיובים|משלוחים',
]
