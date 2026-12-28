// Reads a question about a table: what to calculate, of which rows, per what. Whatever is understood
// is taken out of the text. A word that is left over was not understood, and then nobody calculates.
import {addsUp,dayNumber,exact,lessWord,monthDays,monthNumber,readDays,times,type Days,type Exact} from './tableRead'
import {amounts,cameIn,flows,incomes,mainAmount,mainDate,names,nouns,parties,party,payment,rowNouns,sells,states,tidy,wentOut,words,type Field,type Shape} from './tableWords'

export type Span={from?:number,to?:number}
export type Condition=(
  |{kind:'is',field:Field,values:string[],not?:boolean}
  |{kind:'flag',field:Field,yes:boolean}
  |{kind:'number',field:Field,op:'>'|'<'|'>='|'<='|'='|'between',a:Exact,b?:Exact}
  |{kind:'days',field:Field,spans:Span[]}
  |{kind:'empty',field:Field,empty:boolean})&{
    /** The words of the question. */
    text?:string}
export type Op='sum'|'count'|'average'|'max'|'min'|'list'|'check'|'values'|'overview'
export type Period='month'|'quarter'|'year'|'day'
export type Part={ops:Op[],field?:Field,by?:Field,every?:Period,
  /** The first ones of the groups, or of the rows with max and min. */
  top?:{count:number,low?:boolean,rows?:boolean,
    /** "The most expensive supplier and the cheapest": the other end as well. */
    both?:boolean},
  /** "The first three rows", as they stand in the file. */
  cut?:{count:number,end:boolean},
  where:Condition[],
  /** "on average per month": the sum of every month, and their average. */
  spread?:Period,
  /** "Which suppliers cost more than 5,000?": the names whose number is over that, not the rows. */
  over?:(Condition&{kind:'number'})[],
  /** Money that went out, with a minus in the table: the largest is the one furthest below zero. */
  out?:boolean,
  /** "How much money do we have?": the last balance, never a sum. */
  last?:boolean,
  /** "The total including VAT" and "before the discount": lines below the list that are in the sum, or everything above them. */
  lines?:{titles:string[],without:boolean},
  /** "With shipping", when that is a column. The rows have to show which column holds it. */
  beside?:{field:Field,without:boolean,text:string},
  /** A chart without a word about per what: then it is per name. */
  assumed?:boolean,
  /** The question before it had a condition and this one has none: both answers are given. */
  again?:Condition[]}
/** Something in the question that the table leaves open. */
export type Doubt={why:'column'|'name'|'year'|'paid'|'partly'|'day'|'amount'|'before'|'sides'|'spent'|'earned',choices:string[],
  /** "How much did we spend?": this column says something else. */
  not?:string,
  /** The word of the question that is only a part of these names. */
  word?:string,
  /** Two questions in one: "on Bezeq in May and on Ikea in June". */
  apart?:boolean}
export type Reading={parts:Part[],
  /** Words that nobody understood. */
  left:string[],doubt?:Doubt,
  /** The question asks for a calculation. */
  asks:boolean,
  /** It speaks of this table: its rows, its columns, what is paid, or "that" and "these". A name alone is not enough. */
  about:boolean,
  /** A name out of the table is in it. */
  named:boolean,
  /** "Everything", "all invoices": the conditions before do not count any more. */
  wide:boolean,
  /** The answer is wanted as a chart. */
  chart?:boolean}

const L='(?<![\\p{L}\\p{N}])',R='(?![\\p{L}\\p{N}])',P='[ושהבלמכ]{0,3}'
export const re=(english:string,hebrew='')=>new RegExp([english&&L+'(?:'+english+')'+R,hebrew&&L+P+'(?:'+hebrew+')'+R].filter(s=>s).join('|'),'giu')
const escaped=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')
// What was found stands in the text as one sign of its own: columns, names, numbers, periods, rows.
const C='[\\ue000-\\ue0ff]',V='[\\ue100-\\ue1ff]',N='[\\ue200-\\ue2ff]',D='[\\ue300-\\ue3ff]',M='[\\ue400-\\ue4ff]'
// There are 256 of each kind. What comes after them stays a word, and a long pasted list is not understood.
const sign=(kind:number,i:number)=>i<256&&' '+String.fromCharCode(0xe000+kind*256+i)+' '

export const numberWords=new Map<string,number>(Object.entries({one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,twenty:20,
  'שתי':2,'שני':2,'שתיים':2,'שניים':2,'שלוש':3,'שלושה':3,'שלושת':3,'ארבע':4,'ארבעה':4,'ארבעת':4,'חמש':5,'חמישה':5,'חמשת':5,'שש':6,'שישה':6,'ששת':6,'שבע':7,'שבעה':7,'שבעת':7,'שמונה':8,'שמונת':8,'תשע':9,'תשעה':9,'תשעת':9,'עשר':10,'עשרה':10,'עשרת':10}))
// Words that change nothing. A word that could change the meaning is not here: then the question counts as not understood.
const small=new Set((`a an the is are was were be been being am do does did done have has had having i we you us our ours my mine me your it its they them their theirs
of for from in on at to by with and as so then also too here there now just only still yet already please kindly can could would will shall may tell show give calculate compute find see let know need needs want wants like get got
hi hello hey thanks thank cheers ok okay quickly quick briefly short simply exact exactly precisely precise correctly actual actually really currently currently roughly approximately
that this these those one ones all everything anything any whole entire complete completely full overall altogether together total totals which what whom whose how much many
table tables file files sheet sheets spreadsheet excel csv xlsx document attached attachment enclosed columns column list lists listed question answer result results number numbers figure figures amount amounts sum sums value values money
look looks looking work out up down specific specified particular respective comprehensive detailed following provided aggregate aggregated dataset within during expenditure expenditures recorded listed found successfully individual unique comes come came make makes made put say says exist exists stand stands standing appear appears placed place occur occurs belong belongs
spend spent spending spends cost costs bought buy buys sold sell sells ordered order orders purchased billed invoiced charged happen happened expense expenses going gone go goes went per
ו ה ב ל מ ש כ את של אני אנחנו אתה הם הן הוא היא לי לנו לך לכם בו בה בהם בהן מהם מהן מתוכם מתוכן אותם אותן שלי שלנו שלך להם להן שלהם שלהן
זה זאת זו אלה אלו כזה כאלה מזה בזה לזה הזה הזאת הזו האלה האלו מתוך כל הכול הכל כולם כולן כולו כולה בכלל סך סהכ סכום סכומים הסכום הסכומים בסך ביחד יחד יחדיו סכומי כסף
מה מהו מהי איזה איזו אילו האם כמה יש היה היתה הייתה היו יהיה עוד עדיין כבר גם רק עם על אל אז פה שם כאן עכשיו כרגע ועל ועם ושל וגם
תגיד תגידי תגידו להגיד לומר ספר ספרי לספר תאמר תן תני תנו לתת תראה תראי להראות הראה הצג תציג תציגי להציג תרשום תמצא תמצאי למצוא חשב תחשב תחשבי לחשב חישוב תעשה לעשות תוכל תוכלי אפשר יכול יכולה ניתן בבקשה תודה רבה שלום היי הי
צריך צריכה צריכים רוצה רוצים לדעת לראות להבין
טבלה טבלאות קובץ גיליון אקסל מצורף מצורפת רשימה רשימת עמודה עמודת עמודות נתונים תשובה שאלה מספר מספרים תוצאה
יוצא יוצאת יצא מגיע מגיעה הגיע לכל בכל הוצאנו הוצאתי הוצאו הוציא הוציאה מוציאים עלה עלו עלתה עולה עולים עולות קנה קנתה קנו קנינו קניתי מכרנו מכרתי מכרו מכר נמכר נמכרו נמכרה רכשנו רכש רכשה הזמין הזמינה הזמינו הזמנו נמצא נמצאת נמצאים נמצאות קיים קיימים קיימות מופיע מופיעה מופיעים מופיעות רשום רשומה רשומים רשומות בערך
ערך הערך במהלך בתוך ישנן ישנם ישנו ישנה נראה נראית נראים מוצג מוצגת מוצגים מוצגות שמופיע שמופיעה שמופיעים שמופיעות המופיע המופיעה המופיעים המופיעות הרשום הרשומה הרשומים הרשומות שרשום שרשומה שרשומים שרשומות שנרשמו שזוהו שנמצאו שצורף שצורפה שצורפו שצירפתי שהעליתי שמצורף שמצורפת
`).trim().split(/\s+/u))

// "And how much in April?" says nothing but the new condition. A verb makes it a question of its own.
const light=new Set((`and the a an is are was were be it that this of for from in on at to by with so then also too now did do does has have had just only what which who how much many total sum amount or
ו ה ב ל מ ש כ את של על ועל ושל ועם וגם זה זאת זו הם הן היה היתה הייתה היו יש עם גם אז רק כמה מה איזה איזו אילו מי סך הכל הכול סהכ סכום הסכום`).trim().split(/\s+/u))

type Found={field:Field,many?:boolean,the?:boolean,text:string}
type Named={field:Field,values:string[],text:string}
type Number_={value:Exact,money:boolean,text:string}
/** `year` is a year that was said, `whole` a year without a month. */
type Time={from?:number,to?:number,month?:[number,number],day?:[number,number],year?:number,whole?:boolean,text:string}
type Rows={many:boolean,the:boolean,text:string}

/** The text of a question, from which every understood piece is taken out. */
class Scan{
  word=''
  columns:Found[]=[];values:Named[]=[];numbers:Number_[]=[];times:Time[]=[];rows:Rows[]=[]
  /** "In June 2025 and 2026" can mean two months, or a month and a year. */
  mixed=false
  constructor(public text:string){}
  take(pattern:RegExp,use:(m:RegExpMatchArray)=>string|boolean|void=()=>true){
    let hit=false
    for(const m of [...this.text.matchAll(pattern)].reverse()){
      const put=use(m)
      if(put===false)continue
      hit=true
      this.text=this.text.slice(0,m.index)+(typeof put==='string'?put:' \u00b7 ')+this.text.slice(m.index!+m[0].length)
    }
    this.text=this.text.replace(/ {2,}/gu,' ')
    return hit
  }
  has(pattern:RegExp){return this.text.search(pattern)>=0}
  column(s:string){return this.columns[s.charCodeAt(0)-0xe000]}
  value(s:string){return this.values[s.charCodeAt(0)-0xe100]}
  number(s:string){return this.numbers[s.charCodeAt(0)-0xe200]}
  time(s:string){return this.times[s.charCodeAt(0)-0xe300]}
  row(s:string){return this.rows[s.charCodeAt(0)-0xe400]}
}

// A name as it can stand in a question: with a Hebrew letter in front, in any spacing, with 's behind.
function spelled(name:string,many=false){
  const parts=words(name)
  if(!parts.length)return
  const gap='[\\s,.;:()\'"/&+_-]*',first=parts[0],start=/^ה./u.test(first)?'(?:[ושבלמכ]{0,3}ה{1,2}|[ושבלמכ]{1,3})'+escaped(first.slice(1)):/^[א-ת]/u.test(first)?P+escaped(first):escaped(first)
  if(parts.length===1&&many&&/^\p{L}{3,}$/u.test(first))return new RegExp(L+(/^[א-ת]/u.test(first)?P:'')+'(?:'+plural(first).map(escaped).join('|')+")(?:'s|s')?"+R,'giu')
  const suffix=parts.length>1&&/^(?:ltd|inc|llc|gmbh|co|corp|plc|בעמ)$/u.test(parts.at(-1)!)
  const inner=suffix?parts.slice(1,-1):parts.slice(1),several=many&&!suffix&&parts.length>1&&/^[a-z]{3,}$/u.test(parts.at(-1)!)?'s?':''
  return new RegExp(L+start+inner.map(p=>gap+(/^[א-ת]{2}/u.test(p)?'ה?':'')+escaped(p)).join('')+several+(suffix?'(?:'+gap+escaped(parts.at(-1)!)+R+'\\.?)?':'')+"(?:'s|s')?"+R,'giu')
}
/** "the invoices", "החשבוניות". A noun that begins with ה itself, as הוצאות, is not definite. */
const definite=(text:string,forms:string)=>/^the /iu.test(text)||/^[ושבלמכ]{0,2}ה/u.test(text)&&!new RegExp('^[ושבלמכ]{0,2}(?:'+forms+')$','iu').test(text)
const hebrewStem=(w:string)=>[w,...[1,2,3].filter(n=>/^[ושהבלמכ]+$/u.test(w.slice(0,n))&&w.length-n>1).map(n=>w.slice(n))]
const plural=(w:string)=>/^[a-z]+$/u.test(w)?[w,w+'s',w+'es',w.replace(/y$/u,'ies')]:/[א-ת]$/u.test(w)?[w,w+'ים',w+'ות',w.replace(/[הת]$/u,'ות'),w.replace(/[הת]$/u,'ים'),w.replace(/ה$/u,'ת'),w+'ה',w+'ו']:[w]

/** The months and years of the table decide what "in March" means. */
const dayOf=(d:Date)=>d.getFullYear()*10000+(d.getMonth()+1)*100+d.getDate()
function settle(t:Time,shape:Shape,year?:number):Span|undefined{
  if(!t.month&&!t.day)return {from:t.from,to:t.to}
  const y=year??(shape.years.length===1?shape.years[0]:undefined)
  return y?inYear(t,y):undefined
}
function inYear(t:Time,y:number):Span|undefined{
  if(t.month)return monthDays(y,...t.month)
  const day=dayNumber(y,t.day![0],t.day![1])
  return day?{from:day,to:day}:undefined
}

const monthWord="(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)"
const yearWord='(?:19|20)\\d{2}'
const order:Record<string,number>={first:1,'1st':1,second:2,'2nd':2,third:3,'3rd':3,fourth:4,'4th':4,'ראשון':1,'ראשונה':1,'שני':2,'שנייה':2,'שניה':2,'שלישי':3,'רביעי':4,'א':1,'ב':2,'ג':3,'ד':4}
const nth=(s:string)=>order[s]??Number(s)

// "May I ask", "you may save" and "it may be" are no month. "Total May", "the May invoices" and "May: 2,201.88" are one.
const mayDo=/^ *(?:i|we|you|he|she|it|they|this|that|these|those|there|the|an?|my|our|your|be|have|not|also|still|even|well|never)(?!\p{L})/iu
function isMay(found:string,before:string,after:string){
  if(/month of/iu.test(found)||/(?<!\p{L})(?:in|of|for|since|until|till|from|during|between|through|month)\s*$/iu.test(before))return true
  if(mayDo.test(after)||/(?<!\p{L})(?:i|we|you|he|she|it|they|this|that|which|who|what|there)\s*$/iu.test(before))return false
  return /(?<!\p{L})(?:to|and|by|before|after|or|than|vs|versus|was|is|were|are)\s*$|[-,|(]\s*$/iu.test(before)||
    /^\s*(?:$|[^\p{L}\s]|(?:and|or|to|until|till|vs|versus|compared|than|per|by|for|from|of|in|was|is|were|had|has|with|only|alone|please|together|totals?|sums?|average|amounts?|expenses?|costs|spending|sales|revenues?|purchases?|payments?|invoices?|bills?|orders?|figures?|numbers?|data)(?!\p{L}))/iu.test(after)
}
function findTimes(s:Scan,hebrew:boolean,now:Date){
  const add=(t:Time)=>{s.times.push(t);return sign(3,s.times.length-1)}
  const y=now.getFullYear(),m=now.getMonth()+1
  // Whole dates.
  s.take(/(?<![\p{L}\p{N}.,/-])(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}([./-])\d{1,2}\1(?:\d{4}|\d{2}))(?![\p{N}/-]|[.,]\d)/giu,x=>{
    const parts=x[0].split(/[./-]/u).map(Number),first=x[0].includes('.')||hebrew||parts[0]>12
    if(!first&&parts[0].toString().length<4&&parts[1]<=12&&parts[0]!==parts[1]){s.times.push({text:x[0],day:[0,0]});return sign(3,s.times.length-1)}
    const d=readDays(x[0],first?'day':'month')
    return d?add({...d,year:Math.floor(d.from/10000),text:x[0]}):false
  })
  s.take(new RegExp('(?<![\\p{L}\\p{N}])(?:(\\d{1,2})(?:st|nd|rd|th)?(?: of)? '+P+'('+monthWord+')|('+monthWord+') (\\d{1,2})(?:st|nd|rd|th)?(?![\\p{N}.,]\\d))(?:,? '+P+' ?('+yearWord+'))?'+R,'giu'),x=>{
    const month=monthNumber(x[2]??x[3]),day=Number(x[1]??x[4])
    if(!month||day>31||!day||x[2]==='may'&&!x[5]&&mayDo.test(s.text.slice(x.index!+x[0].length)))return false
    if(!x[5])return add({day:[month,day],text:x[0]})
    const d=dayNumber(Number(x[5]),month,day)
    return d?add({from:d,to:d,year:Number(x[5]),text:x[0]}):false
  })
  // Quarters, halves, months and years.
  s.take(new RegExp(L+'(?:the )?(?:(first|second|third|fourth|1st|2nd|3rd|4th) quarter|q ?([1-4])|quarter ([1-4])|'+P+'רבעון ה?(ראשון|שני|שלישי|רביעי|[1-4א-ד]))(?:,? (?:of |in |של |ב ?)?(?:the year |שנת )?('+yearWord+'))?'+R,'giu'),x=>{
    const q=nth(x[1]??x[2]??x[3]??x[4]),a=q*3-2
    return add(x[5]?{...monthDays(Number(x[5]),a,a+2),year:Number(x[5]),text:x[0]}:{month:[a,a+2],text:x[0]})
  })
  s.take(new RegExp(L+'(?:the )?(?:(first|second|1st|2nd) half(?: of the year)?|h([12])|'+P+'(?:מחצית|חצי) (?:השנה )?ה?(ראשונה|שנייה|שניה|ראשון|שני)(?: של השנה)?)(?:,? (?:of |in |של |ב ?)?(?:שנת )?('+yearWord+'))?'+R+'(?! ?(?:(?:of|in|של) )?(?:(?:the|this|last) )?(?:month|'+P+'(?:חודש|'+monthWord+')))','giu'),x=>{
    const a=nth(x[1]??x[2]??x[3])===1?1:7
    return add(x[4]?{...monthDays(Number(x[4]),a,a+5),year:Number(x[4]),text:x[0]}:{month:[a,a+5],text:x[0]})
  })
  const months=new RegExp('(?<![\\p{L}\\p{N}])(?:(?:the )?month of |'+P+'חודש )?'+P+'('+monthWord+')(?:,? (?:of |של |ב ?)?(?:שנת )?('+yearWord+'))?'+R,'giu')
  s.take(months,x=>{
    const n=monthNumber(x[1])
    if(!n||x[1].toLowerCase()==='may'&&!x[2]&&!isMay(x[0],s.text.slice(0,x.index),s.text.slice(x.index!+x[0].length)))return false
    return add(x[2]?{...monthDays(Number(x[2]),n),year:Number(x[2]),text:x[0]}:{month:[n,n],text:x[0]})
  })
  s.take(new RegExp('(?<![\\p{L}\\p{N}./,-])(\\d{1,2})[./](\\d{4})(?![\\p{N}/]|[.,]\\d)','giu'),x=>Number(x[1])>0&&Number(x[1])<13?add({...monthDays(Number(x[2]),Number(x[1])),year:Number(x[2]),text:x[0]}):false)
  const past=m===1?monthDays(y-1,12):monthDays(y,m-1)
  s.take(re('last month|previous month','חודש (?:שעבר|הקודם|שחלף)'),x=>add({...past,text:x[0]}))
  s.take(re('this month|current month','חודש (?:הזה|הנוכחי|זה)'),x=>add({...monthDays(y,m),text:x[0]}))
  s.take(re('last year|previous year','שנה (?:שעברה|הקודמת|שחלפה)|אשתקד'),x=>add({...monthDays(y-1,1,12),year:y-1,whole:true,text:x[0]}))
  s.take(re('this year|current year','שנה (?:הזאת|הזו|הנוכחית|זו)'),x=>add({...monthDays(y,1,12),year:y,whole:true,text:x[0]}))
  s.take(re('next month|coming month','חודש הבא'),x=>add({...(m===12?monthDays(y+1,1):monthDays(y,m+1)),text:x[0]}))
  s.take(re('next year|coming year','שנה הבאה'),x=>add({...monthDays(y+1,1,12),year:y+1,whole:true,text:x[0]}))
  const date=(back:number)=>{const d=new Date(y,m-1,now.getDate()-back);return d.getFullYear()*10000+(d.getMonth()+1)*100+d.getDate()}
  s.take(re('today','היום'),x=>add({from:date(0),to:date(0),text:x[0]}))
  s.take(re('yesterday','אתמול'),x=>add({from:date(1),to:date(1),text:x[0]}))
  // A year alone, but not a price of 2,026.
  s.take(new RegExp('(?<![\\p{N}.,$€£₪-])(?<!(?:over|above|under|below|than|least|most|מעל|מתחת ל|יותר מ|פחות מ|לפחות|exactly|בדיוק) )(?:(?:the )?year |'+P+'שנת )?('+yearWord+')(?![\\p{N}]|[.,]\\d| ?(?:[$€£₪%]|ils|nis|usd|eur|שקל|שח|dollars?|euros?))','giu'),x=>add({...monthDays(Number(x[1]),1,12),year:Number(x[1]),whole:true,text:x[0]}))
  // 1.4. or 1/4 without a year, only between two of them or after a word for time.
  const short='(\\d{1,2})[./](\\d{1,2})\\.?'
  s.take(new RegExp('(?<![\\p{N}.,/])'+short+'(?= *(?:-|and|to|until|till|ל|עד|ועד) *'+short+'(?![\\p{N}/]|[.,]\\d))|(?<=(?:-|and|to|until|till|ל|עד|ועד|since|מאז|after|before|אחרי|לפני) *)(?<![\\p{N}.,/])'+short+'(?![\\p{N}/]|[.,]\\d)','giu'),x=>{
    const a=Number(x[1]??x[5]),b=Number(x[2]??x[6]),point=x[0].includes('.')
    if(!point&&!hebrew||!dayNumber(2024,b,a))return false
    return add({day:[b,a],text:x[0]})
  })
  // "In June last year", "from June to August of 2025" and "in June and July 2025" name one year for all of it.
  s.take(new RegExp(D+'(?:(?:[ ,\\u2013-]|(?<!\\p{L})(?:and|or|to|until|till|through|in|on|of|the|for|from|during|between|ו|או|ו?עד|ל|ב|של|ה)(?!\\p{L}))*'+D+')+','giu'),m=>{
    const list=[...m[0].matchAll(new RegExp(D,'gu'))].map(x=>({at:x.index!,sign:x[0],t:s.time(x[0])})),years=[...new Set(list.flatMap(({t})=>t.year??[]))],parts=list.filter(({t})=>t.month||t.day||t.year&&!t.whole)
    if(!years.length||!parts.length)return false
    if(years.length>1){
      if(parts.length<list.length||parts.some(({t})=>!t.year))s.mixed=true
      return false
    }
    list.forEach(({at,sign:mark,t},i)=>{
      if(!t.month&&!t.day)return
      // "From November 2025 to February" ends in 2026.
      const near=(k:number)=>{const x=list[k];return x&&/(?<!\p{L})(?:to|until|till|through|ו?עד|ל)(?!\p{L})|[\u2013-]/iu.test(m[0].slice(Math.min(at,x.at)+mark.length,Math.max(at,x.at)))&&!x.t.whole?x.t:undefined}
      const [from]=years,here=inYear(t,from),a=near(i-1),b=near(i+1),shift=!here?0:a?.year&&here.to!<a.from!?1:b?.year&&here.from!>b.to!?-1:0,x=shift?inYear(t,from+shift):here
      if(x)Object.assign(t,x,{year:from+shift,month:undefined,day:undefined})
    })
    return m[0].replace(new RegExp(D,'gu'),x=>s.time(x).whole?' ':x)
  })
}
/** "On Bezeq in May and on Ikea in June" are two questions, and so are "the largest of Bezeq and the smallest of Ikea". In one, Bezeq in June would be counted too. */
function crossed(s:Scan){
  const all=[...s.text.matchAll(crossing)].map(m=>{
    const x=m[0],v=s.value(x),n=s.number(x),t=s.time(x)
    return v?{kind:v.field.name,of:v.values.join('\0')}:t?{kind:'\0t',of:t.text}:n?{kind:'\0n',of:(/\S*\s*$/u.exec(s.text.slice(0,m.index))?.[0]??'')+n.text}:{kind:'\0o',of:String(m.index)}
  }),kinds=[...new Set(all.map(x=>x.kind))]
  return kinds.some((a,i)=>kinds.slice(i+1).some(b=>{
    const runs:{kind:string,of:string}[]=[]
    for(const x of all)if(x.kind===a||x.kind===b){const last=runs.at(-1);if(last?.kind===x.kind)last.of+='\0'+x.of;else runs.push({...x})}
    return runs.some((x,i)=>!!runs[i+3]&&x.of!==runs[i+2].of&&runs[i+1].of!==runs[i+3].of)
  }))
}

export const currencyWord='(?:₪|\\$|€|£|ils|nis|usd|eur|gbp|dollars?|euros?|pounds?|shekels?|שקל(?:ים)?|שח|דולר(?:ים)?|אירו|יורו)'
export const inCurrency:Record<string,RegExp>={'$':re('(?:in )?(?:us )?(?:dollars?|usd)','דולר(?:ים)?'),'€':re('(?:in )?(?:euros?|eur)','אירו|יורו'),'£':re('(?:in )?(?:pounds?|gbp)','פאונד|לירות'),'₪':re('(?:in )?(?:shekels?|nis|ils)','שקל(?:ים)?|שח')}
function findNumbers(s:Scan,apart=false){
  s.take(new RegExp('(?<![\\p{L}\\p{N}.,-])(?:('+currencyWord+') ?)?(?:(?<=^|\\s)-)?(\\d[\\d.,\']*\\d|\\d)(?: ?(k|thousand|million|אלף|מיליון)'+R+')?(?: ?('+currencyWord+')(?!\\p{L}))?(?![\\p{L}\\p{N}]|[.,]\\d)','giu'),x=>{
    const raw=x[2].replace(/'/gu,''),point=raw.lastIndexOf('.'),comma=raw.lastIndexOf(',')
    const mark=point<0&&comma<0?'':point>comma?'.':',',tail=raw.split(mark||' ').at(-1)!
    // In a question 1,000 and 1.000 are a thousand.
    const thousands=!!mark&&(raw.split(mark).length>2||tail.length===3&&/^[1-9]\d{0,2}[.,]\d{3}$/u.test(raw))
    const whole=mark&&!thousands?raw.slice(0,raw.lastIndexOf(mark)):raw,part=mark&&!thousands?tail:''
    if(!/^\d+(?:[.,]\d{3})*$/u.test(whole))return false
    let value=exact(BigInt(whole.replace(/\D/gu,'')+part),part.length)
    if(x[3])value=times(value,exact(/^(?:k|thousand|אלף)$/iu.test(x[3])?1000:1000000))
    if(/(?:^|\s)-\d/u.test(x[0]))value={units:-value.units,scale:value.scale}
    s.numbers.push({value,money:!!(x[1]||x[4]),text:x[0].trim()})
    const coin=x[1]??x[4],found=sign(2,s.numbers.length-1)
    return found&&apart&&coin?found+({'$':'dollars','€':'euros','£':'pounds','₪':'shekels'}[coin]??coin)+' ':found
  })
}

function findNames(s:Scan,shape:Shape){
  const flat=s.text.toLowerCase(),present=new Set(words(s.text).flatMap(w=>[...hebrewStem(w),w.replace(/s$/u,''),...hebrewStem(w).map(x=>'ה'+x)]))
  const all:{field:Field,value:string,pattern:RegExp,length:number}[]=[]
  for(const field of shape.fields){
    const own=field.kind==='date'||field.kind==='number'&&(field.flag||!names(field))?[]:field.flag?states(field):field.values
    for(const value of [...own,...field.titles??[]]){
      // "How much is the VAT?" means the line "VAT 18%".
      const called=field.titles?.includes(value)?value.replace(/\(?\d[\d.,]* ?%\)?/gu,' '):value,parts=words(called)
      if(!parts.length||parts.length>12||!(parts.length===1?plural(parts[0]):[parts[0],parts.join('')]).some(p=>present.has(p))||!parts.slice(1).every(p=>flat.includes(p)||/^(?:ltd|inc|llc|gmbh|co|corp|plc|בעמ)$/u.test(p)))continue
      if(field.kind==='number'&&!field.titles?.includes(value)||/^[\d.,]+$/u.test(value)){
        // A bare number is a name only behind the word for it: "order 1008".
        const before=nouns.find(([role])=>role===field.role)?.slice(1).join('|')??rowNouns.join('|')
        all.push({field,value,length:value.length,pattern:new RegExp('(?:'+re(before,before).source+') (?:number |no\\.? |nr\\.? |מספר |מס )?#?'+escaped(value)+R,'giu')})
      }else if(value.length>1||flat.includes('"'+value.toLowerCase()+'"')){const pattern=/^sub[- ]?total$/iu.test(called)?re('sub[- ]?total'):spelled(called,true);if(pattern)all.push({field,value,pattern,length:parts.join(' ').length})}
    }
  }
  all.sort((a,b)=>b.length-a.length)
  const same=new Map<string,typeof all>()
  for(const x of all){const key=x.pattern.source;same.set(key,[...(same.get(key)??[]),x])}
  for(const [,group] of same){
    const fields=[...new Set(group.map(x=>x.field))]
    s.take(group[0].pattern,m=>{
      // Single letters and small words are names only when they are written like one.
      const text=m[0].trim()
      if((group[0].value.length<2||small.has(words(group[0].value).join(' ')))&&!/["']/u.test(s.text[m.index!-1]??''))return false
      s.values.push({field:group[0].field,values:[...new Set(group.filter(x=>x.field===group[0].field).map(x=>x.value))],text})
      if(fields.length>1)s.values.at(-1)!.field={...group[0].field,name:'\0'+fields.map(f=>f.name).join('\0')}
      return sign(1,s.values.length-1)
    })
  }
}

function findColumns(s:Scan,shape:Shape){
  const add=(field:Field,m:RegExpMatchArray,many=false,forms='')=>{
    const text=m[0].trim();s.columns.push({field,many,the:definite(text,forms),text})
    return sign(0,s.columns.length-1)
  }
  // Named as a column.
  for(const f of [...shape.fields].sort((a,b)=>b.name.length-a.name.length)){
    const name=spelled(f.name)?.source
    if(!name)continue
    s.take(new RegExp('(?:'+L+'(?:the )?["\']?'+name.slice(L.length)+'["\']? (?:column|field)s?'+R+')|(?:'+L+'(?:(?:the )?(?:column|field) (?:called |named )?|'+P+'עמוד(?:ה|ת) (?:של |בשם )?)["\']?'+name.slice(L.length)+'["\']?)','giu'),m=>add(f,m))
  }
  // Longer names than one word, and names that no list knows.
  const listed=(list:string[],f:Field)=>new RegExp('^(?:'+list.join('|')+')$','iu').test(words(f.name).join(' '))
  const known=(f:Field)=>nouns.some(([role,one,many])=>role===f.role&&listed([one,many],f))||listed([...rowNouns,'amount|sum|total|value|סכום|סך|ערך|סהכ'],f)
  // A column "Orders" with 12, 5 and 9 counts them. In a list with days the amounts under "Sales" stand for one sale each.
  const tally=(f:Field)=>f.kind==='number'&&f.whole&&!names(f)&&listed([...rowNouns],f)&&(!f.role||f.role==='amount'&&!shape.fields.some(x=>x.kind==='date'&&x.own))
  // Beside "Income", "the expenses" are the amounts of that column and no rows.
  const pair=flows(shape),several=!mainAmount(shape),side=(f:Field)=>f.index===pair?.in.index||f.index===pair?.out.index||several&&(cameIn(f)||wentOut(f))
  for(const f of [...shape.fields].sort((a,b)=>b.name.length-a.name.length)){
    const parts=words(f.name)
    if(!parts.length||parts.length===1&&(known(f)&&!(f.kind==='number'&&addsUp(f.name))&&!tally(f)&&!side(f)||['paid','date','document','due'].includes(f.role??'')||f.flag))continue
    const forms=parts.length===1?plural(parts[0]):[f.name]
    for(const form of forms){const p=spelled(form);if(p&&s.take(p,m=>add(f,m,form!==parts[0]&&parts.length===1)))break}
  }
  for(const [role,one,many] of nouns){
    const fields=shape.fields.filter(f=>f.role===role)
    if(!fields.length)continue
    // Two columns for the same thing: the question has to name one of them.
    const either=(l:Field[])=>l.length>1?{...l[0],name:'\0'+l.map(f=>f.name).join('\0')}:l[0],field=either(fields)
    // "How many people are coming?", with "Adults" and "Children": these are no names.
    const heads=role==='person'?shape.fields.filter(f=>f.kind==='number'&&/(?:^| )(?:adults?|children|kids|guests?|people|persons|attendees|visitors|participants|members|students|מבוגרים|ילדים|אורחים|אנשים|נפשות|סועדים|משתתפים|מבקרים|תלמידים)(?= |$)/iu.test(tidy(f.name))):[]
    if(heads.length)s.take(re('(?:the )?(?:people|persons)','אנשים'),m=>add(either(heads),m))
    s.take(re('(?:the )?(?:'+many+')',many),m=>add(field,m,true,many))
    s.take(re('(?:the )?(?:'+one+')',one),m=>add(field,m,false,one))
  }
}

const superlatives={
  max:'largest|biggest|highest|greatest|maximum|max|most expensive|priciest|costliest|dearest|most costly',
  min:'smallest|lowest|cheapest|least expensive|minimum|min|least costly|tiniest',
}
const tall='(?:גדול|גבוה|יקר)(?:ה|ים|ות)?',low='(?:קט[נן]|נמו[כך]|זול)(?:ה|ים|ות)?'
const wrongWords=re('wrong|false|mistakes?|errors?|incorrect|faults?|faulty|problems?|issues?|duplicates?|duplicated|duplication|twice|doubles?|doubled|inconsistent|inconsistenc(?:y|ies)|not (?:right|correct|ok|okay|add up|adding up|match)|(?<=(?:everything|all|sums?|totals?|numbers?|amounts?|table|file|list|rows?|look|looks|calculated|entered|(?:is|are) (?:the|my|our|this|these) [^?]{1,40}) (?:is |are |all |really )*)(?:correct|right|ok|okay|in order|consistent)|anomal(?:y|ies)|suspicious|strange|odd|missing|discrepanc(?:y|ies)|irregularit(?:y|ies)',
  'לא (?:בסדר|תקי[נן](?:ה|ים|ות)?|נכו[נן](?:ה|ים|ות)?|מסתדר(?:ת|ים|ות)?|מסתכמ?ם?(?:ת|ים|ות)?|הגיוני(?:ת|ים|ות)?)|טעו(?:ת|יות)|שגיא(?:ה|ות)|תקי[נן](?:ה|ים|ות)?|בסדר|בעי(?:ה|ות)|כפול(?:ה|ים|ות)?|כפילו(?:ת|יות)|פעמיים|נכו[נן](?:ה|ים|ות)?|חסר(?:ה|ים|ות)?|חריג(?:ה|ים|ות)?|מוזר(?:ה|ים|ות)?|שגוי(?:ה|ים|ות)?|מוטע(?:ה|ית|ים|ות)|אי[- ]?(?:סדר(?:ים)?|התאמ(?:ה|ות))|תקל(?:ה|ות)')
const totals='(?:totals?|sums?|ה?סכום|ה?סכומים|ה?סך(?: ה?כו?ל)?|ה?סהכ)'
/** Names, numbers, periods, and the words for a calculation. */
const crossing=new RegExp('[\\ue100-\\ue3ff]|'+re(superlatives.max+'|'+superlatives.min+'|totals?|sums?|averages?|mean|how many|number of',tall+'|'+low+'|סכום|סך|סהכ|ממוצע').source,'giu')
// Calculations that people ask for and that are not here. They get no number, and not from a model either.
const others=re('percent(?:age)?s?|per cent|median|profit|margin|share|ratio|difference|compare|comparison|growth|grow|grew|trend|forecast|predict\\p{L}*|variance|deviation|correlation|more than|less than|second|third|fourth|fifth|rank(?:ing)?|cumulative|running total|convert|exchange rate','אחוז(?:ים)?|חציון|(?:ה)?שני(?:יה|ה)? (?:הכי|ב)|(?:ה)?שלישי(?:ת)? (?:הכי|ב)|רווח(?:ים)?|הפרש|פער|יחס|השווה|להשוות|תשווה|תשווי|השוואה|גידול|גדל(?:ו|ה)?|צמיחה|ירידה|עלייה|מגמה|תחזית|סטיית תקן|שונות|בגודלה|בגודלו|מצטבר|שער|המרה')
const something=re('something|anything|somewhere|any','משהו|דבר|כלשה[ויםן]')

// Around the question: greetings, and who wants to know.
const around=[
  re('good (?:morning|evening|afternoon|day)|dear (?:souldex|sir|madam|assistant)|(?:my|our|the) (?:boss|accountant|bookkeeper|manager|tax advisor|partner|wife|husband|colleague|team|client) (?:is asking|asks?|asked|wants?|wanted|needs?|would like)(?: me)?(?: to (?:know|see|have))?|i (?:am|was) (?:just )?wondering|if possible|as soon as possible|so far|to date|(?:up )?(?:until|till|to) now|thank you(?: (?:so|very) much)?|a lot(?= *[.!]| *$)|(?<=(?:who|(?:which|what) [a-z]+) )(?:sent|issued|billed|charged|wrote)(?: (?:us|me))?(?= (?:the|most|an?) )|(?:i|we) would (?:be (?:very )?(?:grateful|happy|glad)|(?:really |greatly )?appreciate(?: it)?|love to (?:know|see))(?: if)?|(?:i|we)(?: would like to| want to)? request|take a (?:quick |close )?look(?: at)?|(?:alert|warn) (?:me|us)|(?<=(?:if|whether|anything|something|errors?|mistakes?|problems?|issues?) )you (?:notice|spot|see|find|discover|detect)|flag(?= (?:any|all|every|errors?|mistakes?|problems?|issues?))|(?:look|go|run|going|looking) through|in terms of|(?:regarding|concerning|as for)(?= (?:(?:the|this|my|our) )*(?:files?|tables?|lists?|sheets?|spreadsheets?|data)(?!\\p{L}))|(?:inform|advise|notify|update) (?:me|us)(?: (?:of|on|about|with))?|(?:provide|identify|determine|specify|retrieve|obtain|compile)(?: (?:me|us)(?: with)?)?|(?:based on|according to|as per|within)(?= (?:(?:the|this|my|our|that|attached|provided|enclosed|uploaded|following|given|above) )*(?:tables?|files?|lists?|sheets?|spreadsheets?|documents?|data|csv|excel)(?!\\p{L}))',
    '(?:בוקר|ערב|צהריים) (?:טוב|טובים)|(?:בוס|מנהל|מנהלת|רואה ה?חשבון|שותפ?ף?|בעלי|אשתי)(?: שלי| שלנו)? (?:שואל(?:ת)?|שאל(?:ה)?|רוצה(?: לדעת)?|ביקש(?:ה)?(?: ממני)?(?: לדעת)?)|עד (?:עכשיו|כה)|אם (?:אפשר(?:י)?|ניתן|תוכלו?|תוכלי)|בהקדם|אנא|נא|(?:אשמח|נשמח|אודה|נודה)(?: (?:מאוד|מאד|לך|לכם))*(?: ל(?:דעת|קבל|ראות|הבין|שמוע))?|(?:עבור|בשביל)(?:י|נו)|(?:עדכ(?:ן|ני|נו)|תעדכ(?:ן|ני|נו)|דווח(?:י|ו)?|תדווח(?:י|ו)?)(?: (?:אותי|אותנו|לי|לנו))?(?: על)?|(?:תזהה|תזהי|לזהות|לאתר|תאתר|תאתרי)(?: את)?|זהה את|שלחי? (?:לי|לנו)|(?:תריצי?|להריץ|תביאי?|להביא|שלוף|שלפי|תשלוף|תשלפי|לשלוף|סנני?|תסנני?|לסנן|צייני?|תצייני?|לציין|אבקש|נבקש|מבקש(?:ת|ים)?|ו?לבצע|ו?בצעי?|ו?תבצעי?|וצייני?|ופרטי?)(?: (?:לי|לנו|ממך))?(?: את)?|(?:תספור|תספרי|ספור|ספרי)(?: לי| לנו)?(?= כמה)|(?<=(?:מי|ספק) )(?:שלחה?|הוציאה?)(?: לנו| לי)?(?= את )|(?:על (?:בסיס|פי|סמך)|בהתאם ל|בהתבסס על)(?= ?(?:ה ?)?(?:טבלה|טבלאות|קובץ|גיליון|רשימה|נתונים|אקסל)(?!\\p{L}))')]
// The order, the form and the reader of an answer choose no rows.
const form=re('from (?:the )?(?:high|low|big|larg|small)\\p{L}* to (?:the )?(?:high|low|big|larg|small)\\p{L}*|(?:sorted )?(?:in )?(?:descending|ascending|alphabetical)(?: order)?|(?:sorted )?alphabetically|(?:sorted|ranked)(?= *[.,!?]| *$| (?:from|in|by the (?:amount|total|sum)))|for (?:my|our|the|a) (?:boss|accountant|bookkeeper|manager|board|tax (?:return|office|advisor)|meeting)|(?:without|with|no)(?: any| the| two)? (?:rounding|decimals?|cents|comments?|explanations?)|(?:without|no|not as|not) (?:any |an? )?(?:chart|graph|diagram)s?|at a glance|by the way|at once|in one go|once more|(?:keep|make) it (?:short|brief|simple|clear)|in (?:short|brief|detail|full|general)|(?:new|updated|latest|current)(?= (?:data|files?|tables?|sheets?|lists?|version|numbers|figures)(?!\\p{L}))|run(?= (?:the|my|our) numbers)|do the math|separate(?= tables?)|(?:an? |the )?(?:nice |clear |short |quick )?(?:overview|summary)(?= (?:of|per|by|for each))|analy[sz]e|analysis(?: of)?|break(?= (?:[^,.?!]* )?down)|breakdown(?: of)?|group(?= by| the| them| it| all)|(?:a |the )?(?:nice|clear|clean|simple|quick|short)(?= (?:table|list))',
    'מה?(?:גבוה|גדול|נמוך|קטן) ל(?:גבוה|גדול|נמוך|קטן)|(?:ממוי[נן](?:ת|ים|ות)? )?ב?סדר (?:יורד|עולה|אלפביתי)|ממוי[נן](?:ת|ים|ות)?|(?:מסודר|מפורט)(?:ת|ים|ות)?|ל(?:ישיבה|פגישה|הנהלה|בוס|מנהלת?|רואה ה?חשבון|מס הכנסה|יועץ ה?מס)(?: שלי| שלנו)?|(?:בלי|ללא|לא) (?:עיגול|אגורות|ספרות|הסבר(?:ים)?|ב?גרף|ב?תרשים)|ב(?:קצרה|קיצור|תמצית|פירוט|מדויק|מדוייק|מצטבר|מבט (?:אחד|מהיר)|מכה אחת|צורה (?:ברורה|מסודרת|פשוטה))|(?<=(?:קובץ|טבלה|גיליון|נתונים|רשימה) )ה?(?:חדש|מעודכן|עדכני|נוכחי)(?:ה|ת|ים|ות)?|(?:תנתחי?|לנתח|ניתוח|תפרטי?|לפרט|פירוט|תקב[צץ]י?|לקבל)(?: את| של)?|(?:תעש[הי]|לעשות|עשה|עשי) (?:לי |לנו )?סדר(?= ב)|כמו באקסל|לדוגמ[הא]|למשל')
const chart=re('(?:(?:draw|plot|make|create|show|give|display|visuali[sz]e|generate|put|turn)(?: (?:me|us|it|them|this))? )?(?:(?:as|in|into|with|on) )?(?:an? |the )?(?:(?:simple|nice|clear|small|colou?rful) )*(?:(?:(?:bar|line|pie|column|area|donut) )?(?:charts?|graphs?|diagrams?|plots?|histograms?)|(?<=an? )pie)(?: (?:of|for|with|showing|about))?',
  '(?:(?:תצייר|תציירי|צייר|ציירי|לצייר|תעש[הי]|תכין|תכיני|הכן|תרא[הי]|הצג|תציגי?|תן|תני|לעשות|להכין)(?: לי| לנו)? )?(?:גרף|גרפים|תרשים|תרשימים|דיאגרמה|דיאגרמת)(?: (?:עמודות|עוגה|קווי|קווים|מקלות|פאי))?(?: של| עם| על)?')
const persons=re('he|she|him|her|his|hers','(?:הוא|היא)(?= (?:עדיין |כבר |עוד |לא )?(?:הוצי|קנ|שיל|הזמ|חייב|רכש))|אצלו|אצלה|שלו|שלה|ממנו|ממנה|לו|לה|אותו|אותה')
const figure=(o:Op)=>o==='sum'||o==='average'||o==='max'||o==='min'
type Piece={part:Part,doubt?:Doubt,asks:boolean,
  /** Small words that change the answer here: "still", "everything". */
  lost:string[],
  /** "to each": one number for every name of the question before. */
  each:boolean,
  /** "How much did she spend?" needs a name from the question before. */
  person?:string,
  /** "of that", "add them up": the rows of the question before. */
  refers:boolean,
  /** Only a condition, as in "and Tom?". */
  bare:boolean,
  /** Rows without a question, as in "For Bezeq," and "The open invoices from March:". */
  only:boolean,
  /** "everything": all rows, whatever was asked before. */
  wide:boolean,
  /** "and who is it from?" asks for something that the shown row says. */
  detail:boolean,
  /** It names rows or a column itself. */
  named:boolean,
  /** "Is it paid?" about a row that was just shown. */
  row:boolean,
  /** "and which is the most expensive?" asks for the first one of the list before. */
  crown:boolean,
  /** "the invoice" is one of them, and only the message before can say which. */
  single?:string}
const mark='[\\ue000-\\ue1ff\\ue400-\\ue4ff] '
const reference=new RegExp(L+'(?<!'+mark+')(?:that|this|these|those|they|them|it|its|their)'+R+'(?! '+N+')|'+L+'(?<!'+mark+')'+P+'(?:זה|זאת|זו|אלה|אלו|אותם|אותן|הם|הן|מתוכם|מתוכן|מהם|מהן|מזה|להם|להן|שלהם|שלהן)'+R+'(?! '+N+')','iu')
const credit='(?:הודע(?:ה|ת|ות) )?זיכוי(?:ים)?|חשבוניו?ת זיכוי|החזר(?:ים)?'
function credits(shape:Shape){
  const word=/credit|refund|זיכוי|החזר/iu,field=shape.fields.find(f=>f.kind==='text'&&!f.own&&f.values.some(v=>word.test(v)))
  return field&&{field,values:field.values.filter(v=>word.test(v))}
}
/** One part of a question that has only one set of conditions. */
function readPart(s:Scan,shape:Shape):Piece{
  const part:Part={ops:[],where:[]},main=mainAmount(shape),paid=payment(shape)
  // Beside "Nights" or "Shipping" the price is no total. "The cheapest" and "costs more than 100" mean it all the same.
  const priceLike=main?[]:amounts(shape).filter(f=>f.role==='price'||/(?<!\p{L})(?:price|מחיר)(?!\p{L})/iu.test(tidy(f.name))),cost=priceLike.length===1?priceLike[0]:undefined
  const costs=re('costs?|costing|(?:more|less) expensive|cheaper','עולה|עולים|עולות|יקר(?:ה|ים|ות)?|זול(?:ה|ים|ות)?')
  s.take(re('(?:in |of |from )?(?:this|that|the|my|our|these|the attached|attached) (?:table|tables|file|list|sheet|spreadsheet|document|data)','(?:טבלה|קובץ|גיליון|רשימה|נתונים) (?:הזה|הזאת|הזו|האלה|המצורף|המצורפת)'),()=>' ')
  let person:string|undefined
  s.take(persons,m=>{person=m[0].trim();return ' '})
  const pointed=reference.exec(s.text)
  s.word=pointed?.[0].trim()??person??''
  const still=/(?<!\p{L})(?:still|yet|עדיין|עוד)(?!\p{L})/iu.exec(s.text)?.[0]
  const dropped:string[]=[]
  s.take(re('(?:go|goes|going|gone|went) (?:up|down)'),m=>{dropped.push(m[0].trim())})
  const refers=!!person||!!pointed,begins=/^[^\p{L}\p{N}]*(?:is|are|was|were|did|do|does|has|have|האם)(?!\p{L})/iu.test(s.text),named=new RegExp(C+'|'+M,'u').test(s.text)
  let doubt:Doubt|undefined,detail=false,asks=false,came=false,grouped=false,single:string|undefined
  const open=(d:Doubt)=>{doubt??=d}
  if(s.mixed||crossed(s))open({why:'before',choices:[],apart:true})
  const op=(o:Op)=>{if(!part.ops.includes(o))part.ops.push(o)}
  // "Income" and "Expenses" side by side: "How much did we spend?" is about the one, "How much did we sell?" about the other.
  const all=shape.mixed||shape.sides?[]:amounts(shape).filter(f=>!f.percent),single_=(p:(f:Field)=>boolean)=>{const l=all.filter(p);return l.length===1?l[0]:undefined}
  const both_=all.length?flows(shape):undefined,sided={in:single_(cameIn),out:single_(wentOut)},pair=both_??((sided.in||sided.out)&&(!main||main===sided.in||main===sided.out)?sided:undefined);let flow:Field|undefined
  if(pair){
    // What a customer spends is what we sell.
    const ours=s.has(re('we|i|our|my','הוצאנו|הוצאתי|שילמנו|שילמתי|קנינו|קניתי|שלנו|לנו')),whose=ours?[]:[...s.text.matchAll(new RegExp(C+'|'+V,'gu'))].map(m=>(s.column(m[0])??s.value(m[0])).field).filter(f=>f.kind==='text'),theirs=whose.some(f=>f.role==='customer')
    const status=shape.fields.some(f=>f.role==='paid'),named=[...s.text.matchAll(new RegExp(C,'gu'))].some(m=>s.column(m[0]).field.kind==='number')
    const went=[s.take(re('spend|spent|spending|spends|(?:went|goes?|going|gone) out','הוצאנו|הוצאתי|הוצאו|הוציא(?:ה)?|יצאו?'),()=>{came=true}),s.has(re('bought|buy|expenses?|expenditures?|costs?|costing|(?:most|least) (?:expensive|costly)|costliest|priciest|cheapest'+(status?'':'|pay|paid'),'קנינו|קניתי|עלה|עלו|עולה|עולים|הוצאה|הוצאות|עלות|עלויות|(?:הכי )?(?:יקר|זול)(?:ה|ים|ות)?(?: ביותר)?'+(status?'':'|שילמנו|שילמתי')))].some(x=>x)
    // With a column "Profit", "what we made" can be that one too.
    const made=amounts(shape).some(f=>/(?:^| )(?:profits?|margins?|surplus|gains?|net income|רווח(?:ים)?|עודף)(?= |$)/iu.test(tidy(f.name)))?'':'|earn(?:ed)?|(?<=(?:we|i|you|they) )(?:make|made)'
    const got=[s.take(re('(?:came|comes?|coming|got|took|take|brought|bring) in'+made,'הכנסנו|הכנסתי|נכנסו?'),()=>{came=true}),s.has(re('sold|sell|received?','מכרנו|מכרתי|קיבלנו|קיבלתי'))].some(x=>x)
    const [mine,other]=went?[pair.out,pair.in]:[pair.in,pair.out]
    // What Dana sold is not what she earned. Only a column such as "Income" says that.
    const person=pair.in&&!incomes(pair.in)&&!named&&!new RegExp(M,'u').test(s.text)&&(s.has(re('who','מי'))||whose.some(f=>!sells(f)))&&(got||s.has(re('makes?|made|gets?|got','קיבלה|קיבל|קיבלו|הרוויחה?|הרוויחו|השתכרה?|השתכרו')))
    if(went&&got)open({why:'before',choices:[],apart:true})
    else if(person&&!s.has(re('sold|sell|sells','מכר|מכרה|מכרו')))open({why:'earned',not:pair.in!.name,choices:all.filter(f=>f!==pair.in).map(f=>f.name)})
    else if(went&&theirs){if(both_)open({why:'amount',choices:all.map(f=>f.name)})}
    else if((went||got)&&mine&&(both_||got))flow=mine
    else if((went||got)&&!mine&&other&&!named)open({why:went?'spent':'earned',not:other.name,choices:all.filter(f=>f!==other).map(f=>f.name)})
  }
  const amount=()=>{if(!main&&!flow)open({why:'amount',choices:amounts(shape).map(f=>f.name)});return flow??main}
  const several=(f:Field)=>{if(f.name.startsWith('\0')){open({why:'column',choices:f.name.slice(1).split('\0')});return true}return false}

  // What is wrong with the table?
  const added=re('(?:do|does|if|whether|that|which|where|rows?|sums?|amounts?|numbers?) (?:[^.?!]{0,40} )?(?:do(?:es)? )?(?:not )?(?:add|adds) up(?: correctly| right)?')
  // "That is wrong" and "OK, thanks" speak of the answer, not of the table.
  const wondering=/\?/u.test(s.text)||s.has(re('if|whether|what|which|where|find|check|look|search|any|anything|something|verify|validate|review|audit|inspect|list|show','אם|האם|מה|איזה|איזו|אילו|היכן|איפה|תבדוק|תבדקי|בדוק|לבדוק|תמצא|תמצאי|למצוא|חפש|תחפש|תחפשי|לחפש|משהו|תוודא|לוודא|תראה|תראי|הצג'))
  const about=/^[^\p{L}\p{N}]*(?:(?:that|this|it|you|your answer|the answer|זה|זאת|זו|אתה|יש לך|התשובה)(?: (?:is|are|was|made|have|has|לא|היא|הוא))*|(?:ok|okay|right|correct|exactly|בסדר|נכון|מעולה)(?!\p{L}))/iu.test(s.text)
  const doubts=wondering&&!about
  const sums=doubts&&s.has(added)&&!/(?:please|and|then|^) ?add up/iu.test(s.text)&&!s.has(re('how much','כמה'))&&s.take(added),bad=doubts&&s.take(wrongWords)
  if(sums)s.take(new RegExp(L+'(?:(?:to|with|equals?|=|ל) ?)?(?:the )?(?:'+C+'|'+totals+R+')','giu'),()=>' ')
  if(bad)s.take(/(?<=\u00b7 )(?:or|או|ו)(?= \u00b7)/giu,()=>' ')
  if(bad)s.take(new RegExp('(?<=\\u00b7 )'+totals+R+'|'+L+'ה?'+totals+'(?= \\u00b7)','giu'),()=>' ')
  if(sums||bad){op('check');s.take(something);s.take(re('(?:tell me |say |see |check |look )?(?:if|whether) (?:there (?:is|are) )?','(?:(?:תגיד לי|תגידי לי|תבדוק|ו?ל(?:ראות|בדוק)) )?אם (?:(?:יש|קיימ(?:ת|ים|ות)|ישנ[םןהו]|מצאת) )?(?:(?:בו|בה|שם) )?'));s.take(re('there|here|anywhere|everywhere|entered|calculated|(?:in )?(?:every|each|all|any) (?:rows?|lines?|entry|entries)|rows?|lines?|entries','(?:בכל )?(?:שורות|שורה)|חישוב|רישום|בכל מקום'))}
  const checking=s.take(re('(?:double[- ]?)?check(?: (?:this|the|my|our|that) (?:table|file|list|sheet|spreadsheet|data|numbers|figures))?|verify|validate|review|audit|inspect|proofread','תבדוק|תבדקי|בדוק|לבדוק|בדיקה|תוודא|לוודא|תעבור על|לעבור על'))

  // Which rows: paid and not paid.
  let found='',gone=false
  const unpaidWords=re("(?:(?:is|are|was|were|has|have|had|been|be|still|yet|already|do|does|did|we|i|they|you) )*not (?:(?:yet|been|be|already|fully|still|marked|recorded|registered|listed|shown|as) )*(?:paid|pay|settled|payed)(?: (?:for )?yet)?|unpaid|(?:still |currently )?(?:open|outstanding)(?! (?:the|this|my|a) )|(?:still )?ow(?:e|es|ed|ing)(?: us| them| me| him| her)?|(?:still )?(?:left|remaining|remains?|due|have|has|need|needs) to (?:pay|be paid)|(?:still )?to be paid|(?:still|yet) to pay|still due|awaiting payment|waiting for payment|debts?|"+
    '(?:(?:do|does) )?(?:(?:i|we|you|they|he|she) )?(?:will|would|shall|should|must|can|could|may|might|going to|still)(?: (?:i|we|you|they|he|she|still|now|must|should|can|will|may|have to|need to))* pay',
    '(?:עוד|עדיין) (?:אנחנו |אני )?(?:משלמ(?:ים|ת|ות)|משלם|נשלם|אשלם)|(?:נשלם|אשלם|ישלמו)|(?:עוד |עדיין )?(?:לא|טרם|אינ[םןוה]|אינם|אינן|אין) (?:עוד |עדיין |כבר )?(?:שול[מם](?:ה|ו)?|שילמ(?:נו|תי|ו|ה|ת|תם)|שילם|נפרע(?:ו|ה)?|סולק(?:ו|ה)?|משולמ?ם?(?:ות|ים|ת)?)|פתוח(?:ה|ים|ות)?|חייב(?:ים|ת|ות|נו)?|(?:נשאר|נותר)(?:ו|ה)? (?:לנו |לי |עוד )?לשלם|(?:יש|עוד|עדיין)(?: (?:לנו|לי|עוד|עדיין|יש|אפשר|צריך|אנחנו|אני))* לשלם|(?:צרי[כך](?:ים|ה|ות)?|עלינו|עליי) (?:עוד |עדיין )?לשלם|חוב(?:ות)?|ממתי[נן](?:ה|ות|ים)? לתשלום')
  const paidWords=re('(?:(?:is|are|was|were|has|have|had|been|be|already|do|does|did|we|i|they|you|so far|marked|recorded|registered|listed|shown|as|successfully) )*(?:paid|payed|settled)(?: (?:off|already|so far))?|(?:did|already)(?: (?:we|i|they|you|he|she|already))* pay(?: (?:off|already|so far))?|(?<=did [^?.!,]{1,40} )pay(?: (?:off|already|so far))?','(?:כבר )?(?:שול[מם](?:ה|ו)?|שילמ(?:נו|תי|ו|ה|ת|תם)|שילם|נפרע(?:ו|ה)?|משולמ?ם?(?:ות|ים|ת)?)(?: כבר)?')
  const spent=re('(?:(?:do|did|have|had|we|i|they|you|he|she) )+(?:paid|pay)','(?:שילמ(?:נו|תי|ו|ה)|שילם)')
  const pays=re('(?:(?:do|does|we|i|they|you|he|she) )+pays?','(?:אנחנו |אני )?(?:משלמ(?:ים|ת|ות)|משלם)')
  const amountPaid=shape.fields.filter(f=>f.role==='paid'&&f.kind==='number'&&!f.flag)
  const billed=main&&main!==amountPaid[0]?main:amounts(shape).find(f=>f!==amountPaid[0])
  const flagged=(yes:boolean,text:string)=>{if(paid)part.where.push({kind:'flag',field:paid,yes,text});else open(amountPaid.length===1&&billed?{why:'partly',choices:[billed.name,amountPaid[0].name]}:{why:'paid',choices:[]})}
  if(paid)for(const yes of [true,false]){
    const said=[...(yes?paid.flag!.yes:paid.flag!.no),...(yes?['yes','true','כן']:['no','false','לא'])].map(v=>escaped(tidy(v))).filter(v=>v).join('|'),name=spelled(paid.name)?.source
    if(name&&paid.kind!=='date'&&s.take(new RegExp('(?:(?:with|whose|has|have|having|עם) )?(?:(?:the|an?) )?'+name+'["\']? *(?:(?:is|are|=|==|:|equals|of|הוא|היא) *|(?=["\'])|(?<=(?:with|whose|has|have|having|עם) (?:(?:the|an?) )?[^ ]{1,20}["\']? *))["\']?(?:'+said+')["\']?'+R,'giu'),m=>{found=m[0].trim()}))flagged(yes,found)
  }
  // The VAT that somebody has to pay to the state is that of all invoices, not of the open ones.
  if([...s.text.matchAll(new RegExp(C,'gu'))].some(m=>s.column(m[0]).field.role==='vat'))s.take(re('(?<!still )(?:have|has|need|needs) to pay','(?<!עוד |עדיין )(?:צרי[כך](?:ים|ה|ות)?|עלינו|עליי) לשלם'))
  // "Open or overdue" is both, "overdue and not paid yet" is the first one alone.
  let both=false
  const beside=(m:RegExpMatchArray)=>{
    const [a,b]=[new RegExp('('+V+') *(and|or|,|&|/|ו|או)? *(?:the |ה)?$','iu').exec(s.text.slice(0,m.index)),new RegExp('^ *(and|or|,|&|/|ו|או)? *(?:the |ה)?('+V+')','iu').exec(s.text.slice(m.index!+m[0].length))]
    const [sign,link]=a?[a[1],a[2]]:b?[b[2],b[1]]:[]
    if(sign&&link&&s.value(sign).field===paid)both||=!/^(?:and|&|ו)$/iu.test(link)||[...paid!.flag!.yes,...paid!.flag!.no].some(v=>tidy(v)===tidy(m[0]))
  }
  if(s.take(unpaidWords,m=>{found=m[0].trim();beside(m)}))flagged(false,found)
  if(!paid&&amountPaid.length===1&&s.has(paidWords)){s.take(paidWords);part.field=amountPaid[0]}
  // "How much did we pay?" asks for the line "Paid" below the list, and "How much did we pay Ikea?" for the cost.
  else if(!paid&&!s.has(re('already','כבר'))&&!(shape.closing&&!s.values.length&&!s.times.length)&&s.has(spent)){s.take(spent);gone=true}
  else if(s.take(paidWords,m=>{found=m[0].trim();beside(m)})){if(part.where.length)open({why:'before',choices:[]});flagged(true,found)}
  // "How much do we pay Bezeq?" asks for the cost, paid or not.
  if(paid&&s.has(re('how much|most|least|totals?|average|per|each','כמה|הכי|סך|סהכ|ממוצע|לכל')))s.take(pays)
  // Other columns with yes and no.
  for(const f of shape.fields.filter(f=>f.flag&&f!==paid)){
    const forms=[...new Set(plural(words(f.name).join(' ')))].map(escaped).join('|')
    if(s.take(re('not (?:yet |been )?(?:'+forms+')','(?:לא|טרם|אינ[םןוה]) (?:'+forms+')')))part.where.push({kind:'flag',field:f,yes:false})
    else if(s.take(re('(?:'+forms+')','(?:'+forms+')')))part.where.push({kind:'flag',field:f,yes:true})
  }

  // "How much money do we have?" asks for the balance, not for the sum of what came in and went out.
  let has=''
  const holds=shape.mixed||!!shape.sides||shape.fields.some(f=>f.role==='balance')
  s.take(re('how much(?: money| cash)? (?:do|did|does) (?:we|i|you|they) (?:(?:still|currently|now) )?have(?! to(?!\\p{L}))(?: left)?(?: (?:now|today|right now|at the moment|currently))?(?: (?:in|on|at) (?:the|our|my) (?:bank(?: account)?|accounts?))?|how much(?: money| cash)? (?:is|was) (?:there |left |still )*(?:in|on) (?:the|our|my) (?:bank(?: account)?|accounts?)(?: now)?|how much(?: money| cash)? (?:is|was) left(?: (?:in|on) (?:the|our|my) (?:bank(?: account)?|accounts?))?',
    'כמה (?:כסף )?(?:יש|נשאר|נותר)(?: (?:לי|לנו|עוד|עכשיו|היום))*(?: (?:בבנק|בחשבון(?: ה?בנק)?|בעו["״]?ש|בקופה))'+'|כמה (?:כסף )?(?:(?:יש|נשאר|נותר) (?:לי|לנו)|נשאר|נותר)(?: (?:עוד|עכשיו|היום))*'),m=>{
    if(!holds&&!/(?<!\p{L})(?:bank|accounts?|בבנק|בחשבון|בעו["״]?ש|בקופה)(?!\p{L})/iu.test(m[0]))return false
    const all=shape.fields.filter(f=>f.role==='balance'&&f.kind==='number')
    op('sum')
    if(all.length===1){part.field=all[0];part.last=true}else has=(/(?<!\p{L})(?:have|left|bank|accounts?|יש|נשאר|נותר)(?!\p{L})/iu.exec(m[0])??m)[0]
    return ' '
  })

  const lately=(m:RegExpMatchArray)=>{
    const field=s.column(m[1]).field
    if(field.role!=='balance'||field.kind!=='number')return false
    part.field=field;part.last=true;op('sum');return ' '
  }
  s.take(new RegExp(L+'(?:(?:the|our|my) )?(?:last|latest|current|final|closing|present|newest) ('+C+')(?: (?:in|on|of) (?:the|our|my) (?:bank(?: account)?|accounts?))?','giu'),lately)
  s.take(new RegExp('('+C+') ה?(?:אחרונה|נוכחית|סופית|עדכנית)(?: (?:בחשבון(?: ה?בנק)?|בבנק))?','gu'),lately)

  // Which rows: with or without tax is another column, not another row.
  const below=[...new Set(shape.fields.flatMap(f=>f.titles??[]))].filter(v=>addsUp(v)&&!shape.fields.some(f=>f.values.includes(v)));let lined=''
  const line=(titles:string[],without:boolean,said:string)=>{
    if(!titles.length||titles.some(v=>!below.includes(v))||part.lines&&part.lines.without!==without)return false
    part.lines={titles:[...(part.lines?.titles??[]),...titles],without};lined+=' '+said.replace(new RegExp(V,'gu'),x=>s.value(x).text);return ' \u00b7 '
  }
  const taxed=(role:'net'|'total',said:string)=>{const f=shape.fields.filter(x=>x.role===role&&x.kind==='number'),put=shape.fields.some(x=>x.role==='net'||x.role==='vat')?false:line(below.filter(v=>/(?<!\p{L})ה?(?:vat|tax|gst|מע["״']{0,2}מ|מס)(?!\p{L})/iu.test(v)),role==='net',said);if(put)return put;if(f.length===1)part.field=f[0];else if(role==='net'||shape.fields.some(x=>x.role==='net'))open({why:'column',choices:amounts(shape).map(x=>x.name)});return ' \u00b7 '}
  const vatWord='(?:'+C+'|vat|tax|מעמ|מס)'
  const isVat=(m:RegExpMatchArray)=>{const c=m[0].match(new RegExp(C,'u'));return !c||s.column(c[0]).field.role==='vat'}
  const ofRows=new RegExp(L+'(?:which|what|how many|list|show|count|number of|'+P+'(?:איזה|איזו|אילו|אלו|כמה|מספר|רשימת))(?: (?:of|the|me|all|are|ה))* '+M,'iu').exec(s.text),oneByOne=!!ofRows&&s.row(ofRows[0].at(-1)!).many&&!s.row(ofRows[0].at(-1)!).the
  // "Which invoices have VAT?" and "How many are without VAT?" ask for rows.
  s.take(new RegExp(L+'(?:(?:that |which )?(?:have|has|having|contain|contains)'+(oneByOne?'|with|'+P+'(?:עם|כולל(?:ות|ים)?|ש?יש(?: (?:להן|להם|בהן|בהם))?)':'')+') (?:an? |any |the |ה)?('+C+')','giu'),m=>{
    const f=s.column(m[1]).field
    if(several(f)||new RegExp('^ (?:(?:of|over|under|above|below|between|at|from|more|less|=) )*(?:'+N+'|'+V+')','iu').test(s.text.slice(m.index!+m[0].length)))return false
    part.where.push(f.kind==='number'?{kind:'number',field:f,op:'>',a:exact(0)}:{kind:'empty',field:f,empty:false});return ' '
  })
  if(oneByOne)s.take(new RegExp(L+'(?:without|with no|have no|has no|having no|'+P+'(?:בלי|ללא|ש?אין(?: (?:להן|להם|בהן|בהם))?)) (?:any |the )?('+C+')','giu'),m=>{
    const f=s.column(m[1]).field
    if(several(f)||f.kind!=='number'||f.role==='amount'||f.role==='total')return false
    part.where.push({kind:'number',field:f,op:'=',a:exact(0)});return ' '
  })
  s.take(new RegExp(L+'(?:without|excluding|excl\\.?|before|ex|net of|'+P+'(?:לפני|ללא|בלי|לא כולל)) (?:the )?ה?'+vatWord+R,'giu'),m=>isVat(m)?taxed('net',m[0]):false)
  s.take(new RegExp(L+'(?:with|including|incl\\.?|after|'+P+'(?:עם|כולל|אחרי)) (?:the )?ה?'+vatWord+R,'giu'),m=>isVat(m)?taxed('total',m[0]):false)
  if(below.length)s.take(new RegExp(L+'(with|including|incl\\.?|inclusive of|after|plus|minus|less|without|excluding|excl\\.?|exclusive of|before|ex|net of|'+P+'(?:עם|כולל|אחרי|לאחר|בתוספת|פחות|לפני|ללא|בלי|לא כולל)) (?:the |a |any )?('+V+')','giu'),m=>{
    // "Minus the discount" has the discount in it.
    const {values}=s.value(m[2]),less=/^(?:minus|less|.{0,3}פחות)$/iu.test(m[1])
    return line(values,less?!values.every(v=>lessWord.test(v)):/^(?:without|ex|before|net)|(?:לפני|ללא|בלי|לא כולל)$/iu.test(m[1]),m[0])
  })

  // "The total with shipping" and "before the discount", when these are columns.
  if(s.has(re('how much|totals?|sums?|altogether|all together|everything|average','כמה|סך|סהכ|סכום|ביחד|הכול|הכל|ממוצע'))&&!s.has(re('which|list|show|tables?|columns?','אילו|איזה|איזו|רשימה|תראה|תראי|הצג|תציג|טבלה|עמוד(?:ה|ות)')))
    s.take(new RegExp(L+'(with|including|incl\\.?|inclusive of|after|plus|minus|less|without|excluding|excl\\.?|exclusive of|before|ex|net of|'+P+'(?:עם|כולל|אחרי|לאחר|בתוספת|פחות|לפני|ללא|בלי|לא כולל)) (?:the |a |any |ה )?('+C+')','giu'),m=>{
      const f=s.column(m[2]).field,less=/^(?:minus|less|.{0,3}פחות)$/iu.test(m[1])
      if(several(f)||f.kind!=='number'||f.role==='vat'||f.role==='net'||!addsUp(f.name)||part.beside)return false
      part.beside={field:f,without:less?!lessWord.test(f.name):/^(?:without|ex|before|net)|(?:לפני|ללא|בלי|לא כולל)$/iu.test(m[1]),text:(m[1]+' '+f.name).trim()};return ' \u00b7 '
    })

  // Which rows: periods.
  const spans:Span[]=[],day=mainDate(shape),ends:Span={}
  // "What do we have to pay in June?" is about the due dates, "what do we have to pay for June?" about the invoices of June.
  const sinceMonth=/^[ושכ]{0,2}מ(?:ינואר|פברואר|מר[ץס]|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)/u,issued=s.text.search(new RegExp(L+'(?:for|of|from|since|על|של|בגין|מאז) '+D,'iu'))>=0||s.times.some(t=>sinceMonth.test(t.text)),payDay=!issued&&part.where.some(w=>w.kind==='flag'&&!w.yes)&&/(?:to (?:be )?pa(?:y|id)|לשלם)$/iu.test(found)
  let dated=false
  const settled=(a:Time,b?:Time)=>{
    if([a,b].some(t=>t?.day?.[0]===0)){open({why:'day',choices:[(a.day?.[0]===0?a:b!).text]});return}
    const year=[a,b].map(t=>t?.from?Math.floor(t.from/10000):undefined).find(y=>y),x=settle(a,shape,year),y=b&&settle(b,shape,year)
    if(!x||b&&!y)open({why:'year',choices:shape.years.map(String)})
    if(x&&y&&y.to!<x.from!)open({why:'year',choices:[]})
    return x&&{from:x.from,to:(y??x).to}
  }
  // "after June and before September" is one period, "in June and in August" are two.
  const span=(x?:Span)=>{
    dated=true
    if(x?.from!==undefined&&x.to!==undefined)spans.push(x)
    else if(x?.from!==undefined)ends.from=Math.max(ends.from??0,x.from)
    else if(x?.to!==undefined)ends.to=Math.min(ends.to??99999999,x.to)
    return ' \u00b7 '
  }
  // "בין מרץ ליוני": the "to" is written together with the month.
  s.take(new RegExp(L+P+'בין ?('+D+') ?('+D+')','giu'),m=>/^[לו]/u.test(s.time(m[2]).text)?span(settled(s.time(m[1]),s.time(m[2]))):false)
  // "In June or July" are the rows of both. "What was the most expensive, June or July?" compares them.
  if(s.has(new RegExp(M,'u'))||!s.has(re(superlatives.max+'|'+superlatives.min+'|most|least|more|less|better|worse','הכי|ביותר|יותר|פחות|'+tall+'|'+low)))s.take(new RegExp('(?<='+D+') *(?:or|או) *(?=(?:in |during |ב ?)?'+D+')','giu'),()=>' and ')
  s.take(new RegExp(L+'(?:between|from|'+P+'בין|מ)? ?('+D+') *(?:and|to|until|till|through|thru|up to|-|ל|עד|ועד|לבין|ו(?=\\s))(?: (?:the end of|end of|סוף))? *('+D+')','giu'),m=>{
    // "in March and April" are two months, "between March and May" are three.
    const two=/^(?:and|ו)$/iu.test(m[0].replace(/^.*?[\ue300-\ue3ff]/u,'').replace(/[\ue300-\ue3ff].*$/u,'').trim())&&!/^(?:between|from|\S*בין|מ)/iu.test(m[0].trim())
    if(two){span(settled(s.time(m[1])));return span(settled(s.time(m[2])))}
    return span(settled(s.time(m[1]),s.time(m[2])))
  })
  const next=(n:number,step:number)=>{const d=new Date(Date.UTC(Math.floor(n/10000),Math.floor(n/100)%100-1,n%100+step));return d.getUTCFullYear()*10000+(d.getUTCMonth()+1)*100+d.getUTCDate()}
  s.take(new RegExp(L+'(?:after|אחרי|לאחר) ('+D+')','giu'),m=>{const x=settled(s.time(m[1]));return span(x&&{from:next(x.to!,1)})})
  s.take(new RegExp(L+'(?:before|prior to|לפני) ('+D+')','giu'),m=>{const x=settled(s.time(m[1]));return span(x&&{to:next(x.from!,-1)})})
  // "The invoices from May" are those of May. "What did we spend from May?" begins there.
  const behindRows=M+' (?:(?:\\u00b7|,|still|already|yet|only|just|all|עוד|עדיין|כבר|רק|כל|that|which|those|are|is|were|have|been|from|of|by|for|at|to|in|on|and|or|the|not|except|without|excluding|outside|other|than|over|above|under|below|more|less|least|most|up|larger|smaller|higher|lower|between|ש|מ|ל|של|ב|על|ו|או|לא|שלא|חוץ|מחוץ|בלי|ללא|למעט|מלבד|מעל|מתחת|יותר|פחות|לפחות|בין|גדולות|קטנות|'+V+'|'+N+'|'+C+') )*'
  s.take(new RegExp('(?:from )?('+D+') (?:and (?:on|later|after)(?! (?:the |an? )?[\\ue000-\\ue4ff])|onwards?|ואילך|והלאה)'+R,'giu'),m=>{const x=settled(s.time(m[1]));return span(x&&{from:x.from})})
  s.take(new RegExp('(?<='+behindRows+')(?:from|מ) ?('+D+')(?! *(?:on|onwards|onward|ואילך|והלאה|to|until|till|through|עד|-)(?!\\p{L}))','giu'),m=>span(settled(s.time(m[1]))))
  // "As of today" is until today. With another day it can mean both.
  s.take(new RegExp(L+'(?:as (?:of|at|per)) ?('+D+')','giu'),m=>{
    const t=s.time(m[1]),said=t.text.trim(),x=settled(t)
    if(!x)return false
    if(!/^(?:today|yesterday|ל?היום|ל?אתמול)$/iu.test(said))dropped.push((/[א-ת]/u.test(said)?'נכון ':'as of ')+said.replace(/^month of /iu,''))
    return span({to:x.to})
  })
  s.take(new RegExp(L+'(?:since|from|(?:starting|beginning)(?: (?:in|from|on))?|מאז|החל(?: [במ])?|מ) ('+D+')(?: (?:on|onwards|onward|ואילך|והלאה))?','giu'),m=>{const x=settled(s.time(m[1]));return span(x&&{from:x.from})})
  s.take(new RegExp(L+'(?:until|till|through|up to|by|עד)(?: (?:the end of|end of|סוף))? ('+D+')(?: (?:inclusive|כולל))?','giu'),m=>{const x=settled(s.time(m[1]));return span(x&&{to:x.to})})
  s.take(new RegExp('('+D+')','giu'),m=>{
    const t=s.time(m[1]),x=settled(t)
    // "כמה הוצאנו ממאי" begins in May, "החשבוניות ממאי" are those of May.
    return span(x&&t.month&&sinceMonth.test(t.text)&&!new RegExp(behindRows+'$','u').test(s.text.slice(0,m.index))?{from:x.from}:x)
  })
  if(dated){
    // "due in March" and "paid in March" have a column of their own when the table has one.
    const due=shape.fields.find(f=>f.role==='due'&&f.kind==='date'),on=paid?.kind==='date'?paid:undefined
    const field=due&&(s.take(re('due|payable','לתשלום'))||payDay)?due:on&&part.where.some(w=>w.kind==='flag'&&w.yes)?on:day
    if(!field)open({why:'column',choices:shape.fields.filter(f=>f.kind==='date').map(f=>f.name)})
    else{
      const text=s.times.map(t=>t.text).join(', ')
      if(spans.length)part.where.push({kind:'days',field,spans:spans.sort((a,b)=>a.from!-b.from!),text})
      if(ends.from!==undefined&&ends.to!==undefined&&ends.from>ends.to)open({why:'before',choices:[]})
      if(ends.from!==undefined||ends.to!==undefined)part.where.push({kind:'days',field,spans:[ends],text})
    }
  }

  // Which rows: larger and smaller.
  const compared=(m:RegExpMatchArray,op:'>'|'<'|'>='|'<='|'='|'between')=>{
    const c=m[0].match(new RegExp(C,'u')),ns=[...m[0].matchAll(new RegExp(N,'gu'))].map(x=>s.number(x[0]))
    // "more than 3 orders" compares a number of rows, not an amount.
    const next=s.text.slice(m.index!+m[0].length).trimStart(),name=s.value(next[0]??''),column=s.column(next[0]??''),said=(name??column)?.text??''
    // "מעל 1000 בחיפה" are two conditions. "In" is written together with the name.
    const apart=/^[בלמ]/u.test(said)&&!(name?.values??[column!.field.name]).some(v=>tidy(v)[0]===said[0])
    if(!apart&&new RegExp('^(?:'+M+'|'+C+'|'+V+'|times|פעמים|days|ימים|months|חודשים)','u').test(next)&&!ns[0].money)return false
    // "Which suppliers cost more than 2,000?" compares the amount, not the supplier.
    const own=c&&s.column(c[0]).field,other=own&&own.kind!=='number'&&!own.name.startsWith('\0'),field=own&&!other?own:cost&&s.has(costs)?cost:amount()
    if(!field||several(field))return ' \u00b7 '
    part.where.push({kind:'number',field,op,a:ns[0].value,...(ns[1]?{b:ns[1].value}:{}),text:m[0].replace(new RegExp(N,'gu'),x=>s.number(x).text).replace(new RegExp(C,'gu'),x=>s.column(x).text).trim()})
    return (other?' '+c![0]:'')+' \u00b7 '
  }
  const on='(?:'+C+' (?:(?:is|are|was|were|of|that is|that are|הוא|היא|של|ב) )*)?(?:(?:is|are|was|were|worth|costing|cost|costs|with|for) )*'
  const sized=(e:string,h:string,behind='')=>new RegExp(L+on+'(?:'+[e&&'(?:'+e+') ?(?:the )?'+N,h&&P+'(?:'+h+') ?'+N,behind&&N+' (?:'+behind+')'+R].filter(x=>x).join('|')+')','giu')
  s.take(new RegExp(L+on+'(?:(?:between|from) '+N+' *(?:and|to|-) *'+N+'|'+P+'(?:בין|מ) '+N+' *(?:ל|עד|ועד|לבין|-) *'+N+')','giu'),m=>compared(m,'between'))
  s.take(sized('(?:at least|no less than|not less than|not (?:under|below)|minimum(?: of)?|>=|≥)','לפחות|לא פחות מ|לא מתחת ל|החל מ','or (?:more|above|over|higher)|and (?:more|above|up|over)|ומעלה|או יותר'),m=>compared(m,'>='))
  s.take(sized('(?:at most|up to|no more than|not more than|not (?:over|above)|maximum(?: of)?|<=|≤)','לכל היותר|לא יותר מ|לא מעל|עד','or (?:less|under|below|lower)|and (?:less|below|under)|ומטה|או פחות'),m=>compared(m,'<='))
  s.take(sized('(?:over|above|beyond|exceed(?:s|ing)?|(?:more|greater|larger|bigger|higher|more expensive) than|>)','מעל(?: ל)?|יותר מ|'+tall+' (?:יותר )?מ|עול(?:ה|ים|ות) על'),m=>compared(m,'>'))
  s.take(sized('(?:under|below|beneath|(?:less|smaller|lower|cheaper|less expensive) than|<)','מתחת ל|פחות מ|'+low+' (?:יותר )?מ'),m=>compared(m,'<'))
  s.take(sized('(?:exactly|equal to|equals|precisely|=)','בדיוק|שווה ל|שווים ל'),m=>compared(m,'='))
  const zero=(op:'<'|'>')=>{const f=amount();if(f)part.where.push({kind:'number',field:f,op,a:exact(0)})}
  if(s.take(re('negative|below zero|under zero|less than zero','שליל(?:י|ית|יים|יות)|מתחת לאפס|במינוס')))zero('<')
  if(s.take(re('positive|above zero','חיובי(?:ת|ים|ות)?|מעל לאפס|מעל אפס')))zero('>')
  // Credit notes: by the word for them in the table, otherwise by the sign of the amount.
  s.take(re('credits?(?: (?:notes?|memos?))?|refunds?',credit),m=>{
    const found=credits(shape)
    if(found)part.where.push({kind:'is',...found})
    else zero('<')
    s.rows.push({many:true,the:definite(m[0].trim(),credit),text:m[0]})
    return sign(4,s.rows.length-1)
  })
  // Money that went out or came in, when the table holds both.
  const side=(out:boolean)=>{if(shape.mixed==='unsure'&&!shape.sides)open({why:'sides',choices:[]});else if(shape.sides)part.where.push({kind:'is',field:shape.sides.field,values:out?shape.sides.out:shape.sides.in});else zero(out?'<':'>')}
  if(shape.mixed||shape.sides){
    // "The most expensive month" of a bank statement is the one in which the most went out.
    // Where the table holds what came in too, the expenses are not all of its rows.
    // In a list of goods with In and Out, "sold" means out. Only money is read the other way.
    const called=(p:RegExp)=>[...s.text.matchAll(new RegExp(M,'gu'))].some(m=>p.test(s.row(m[0]).text)),goods=!!shape.sides?.out.some(v=>/^(?:out|outgoing|יציאה)$/iu.test(tidy(v)))
    // "Who bought the most from us?" paid us. "Who got the most money from us?" was paid by us.
    const us=s.has(re('from (?:us|me)','מאיתנו|מאתנו|ממני')),sold=us&&s.has(re('bought|buys?|ordered|purchased','קנו|קנה|קנתה|רכשו?|הזמינו?|הזמין'))
    const went=[s.take(re('spend|spent|spending|spends|outgoings?|withdrawals?|(?:went|goes?|going|gone) out','הוצאנו|הוצאתי|הוצאו|הוציא(?:ה)?|יצאו?|משיכות')),called(/expense|הוצא/iu),!goods&&(called(/purchase|קני[יה]|רכיש/iu)||s.has(re('bought|buy','קנינו|קניתי')))].some(x=>x)||gone||s.has(re('(?:most|least) (?:expensive|costly)|costliest|priciest|cheapest','(?:הכי )?(?:יקר|זול)(?:ה|ים|ות)?(?: ביותר)?'))
    const got=[s.take(re('income|earn(?:ed)?|received?|deposits?|incoming|revenues?|(?:came|comes?|coming|got|took) in','הכנס(?:ה|ות)|הכנסנו|נכנסו?|קיבלנו|קיבלתי|הפקדות')),!goods&&(called(/sale|מכיר/iu)||s.has(re('sold|sell','מכרנו|מכרתי')))].some(x=>x)
    // "How much did I pay in fees?" is about "Fee" in every row, also where money came in.
    const extra=[...s.text.matchAll(new RegExp(C,'gu'))].map(m=>s.column(m[0]).field).some(f=>f.kind==='number'&&!f.role&&f.index!==main?.index)
    if((us?!sold:went)&&!extra){side(true);part.out=!shape.sides||undefined}
    if((us?sold:got)&&!extra)side(false)
  }else if(pair){/* found above */}
  else if(shape.names.some(n=>/sale|order|income|revenue|customer|מכירות|הזמנות|הכנסות|לקוחות/iu.test(n))||shape.fields.some(f=>f.role==='customer')){
    if(s.take(re('income|earn(?:ed)?|revenues?|turnover|(?:take|taken|took|bring|brought|came|come|comes|coming) in|(?<=(?:we|i|you|they) )(?:make|made)','הכנס(?:ה|ות)|מחזור|הכנסנו')))came=true
  }else s.take(re('(?:came|come|comes|coming) in|(?<=(?:did|have) (?:we|i|you|they) )(?:make|made)'),m=>{dropped.push(m[0].trim())})

  // "כמה כיסאות" asks how many, "כמה ארנונה" how much.
  s.take(new RegExp(L+P+'כמה (?='+V+')','giu'),m=>{
    const {text,field}=s.value(s.text[m.index!+m[0].length]),pieces=shape.fields.filter(f=>f.role==='quantity'&&f.kind==='number')
    // "כמה לחם קנינו?" asks for the pieces.
    if(pieces.length===1&&(field.role==='item'||!field.role&&field.own)&&s.has(re('','קנינו|קניתי|קנו|קנה|מכרנו|מכרתי|הזמנו|הזמנתי|רכשנו|רכשתי'))){part.field=pieces[0];op('sum');return ' '}
    if(field.role&&parties.includes(field.role)||!/(?:ים|ות)(?!\p{L})/u.test(text)||/(?:^|\s)ה|מים(?!\p{L})/u.test(text))return false
    op('count');return ' '
  })

  // Which rows: names out of the table.
  const is=(list:Named[],not:boolean)=>{
    for(const field of new Set(list.map(v=>v.field))){
      if(several(field))continue
      const values=[...new Set(list.filter(v=>v.field===field).flatMap(v=>v.values))],before=part.where.find(w=>w.kind==='is'&&w.field===field&&!w.not===!not)
      if(before?.kind==='is'){before.values=[...new Set([...before.values,...values])];before.text=[...list.filter(v=>v.field===field).map(v=>v.text),before.text].filter(x=>x).join(', ')}
      else part.where.push({kind:'is',field,values,...(not?{not:true}:{}),text:list.filter(v=>v.field===field).map(v=>v.text).join(', ')})
    }
    return ' \u00b7 '
  }
  const oneName='(?:'+C+' (?:(?:is|are|=|:|equals|called|named|הוא|היא) *)?)?(?:the )?'+V,more=' *(?:,|and|or|&|nor|ו|או|או ל|או מ|ו ל|ו מ) *(?:from |for |to |of |by |the |מ |ל |ב |של )?'+V,listed=oneName+'(?:'+more+')*'
  // "supplier Bezeq" is one name, "customers from Haifa" are a column and a name of another one.
  const chosen=(text:string,not:boolean)=>{
    const c=text.match(new RegExp(C,'u'))?.[0],names=[...text.matchAll(new RegExp(V,'gu'))].map(x=>s.value(x[0]))
    // "From Bezeq or in Haifa" are the rows of both. Together the conditions would leave those that are both.
    for(const m of text.matchAll(new RegExp('('+V+') *(or|או) [^\\ue100-\\ue1ff]*(?='+V+')','giu')))if(s.value(m[1]).field!==s.value(text[m.index!+m[0].length]).field)dropped.push(m[2])
    return (c&&s.column(c).field!==names[0].field?c+' ':'')+is(names,not)
  }
  s.take(new RegExp(L+'(?:(?:without|except(?: for)?|excluding|excl\\.?|apart from|other than|all but|but not)(?: (?:those|the ones|ones)(?: (?:from|for|by|of|to|in|at|with))?)?|except (?:from|for|in|at|to|by|of|on)|outside(?: of)?|not(?: (?:from|for|by|of|to|in|at|with))?|minus|(?:שה(?:ן|ם|יא|וא) )?'+P+'(?:חוץ|מלבד|למעט|בלי|ללא|פרט ל|להוציא|מחוץ|לא כולל|(?:אבל |אך )?לא)(?: (?:אלה |אלו )?(?:מ|של|ל|ב|את|עם))?) '+oneName+'(?:'+more+'| '+V+')*','giu'),m=>{
    // In "חוץ מבזק ואיקאה" the "and" is written together with the name.
    const end=[...m[0].matchAll(new RegExp('(?<='+V+' )'+V,'gu'))].find(x=>!/^ו/u.test(s.value(x[0]).text))?.index??m[0].length
    return chosen(m[0].slice(0,end),true)+m[0].slice(end)
  })
  s.take(new RegExp(listed,'giu'),m=>chosen(m[0],false))
  const state=part.where.find(c=>c.kind==='is'&&!c.not&&c.field===paid),marked=part.where.find(c=>c.kind==='flag'&&c.field===paid)
  if(state?.kind==='is'&&marked?.kind==='flag'){
    const all=marked.yes?paid!.flag!.yes:paid!.flag!.no,inside=state.values.every(v=>all.includes(v))
    if(both)state.values=[...new Set([...all,...state.values])]
    if(both||inside)part.where=part.where.filter(c=>c!==(both&&inside?state:marked))
    else open({why:'before',choices:[]})
    s.take(/(?<=\u00b7 )(?:and|or|,|&|\/|ו|או)(?= \u00b7)/giu,()=>' ')
  }
  // Rows with an empty cell.
  s.take(new RegExp(L+'(?:without|with no|have no|has no|having no|no|missing|lacking|'+P+'(?:בלי|ללא|אין|אין להם|אין להן|חסר(?:ה|ים|ות)?)) (?:an? |any |the )?('+C+')','giu'),m=>{
    const f=s.column(m[1]).field
    if(several(f))return ' \u00b7 '
    if(f.kind==='number'&&f.role!=='amount'&&f.role!=='total')return false
    part.where.push({kind:'empty',field:f,empty:true})
  })
  s.take(re('(?:without|with no|have no|has no|missing) (?:an? |any |the )?(?:amount|value|sum|total)','(?:בלי|ללא|אין|חסר) (?:סכום|ערך)'),()=>{const f=amount();if(f)part.where.push({kind:'empty',field:f,empty:true})})
  s.take(re('(?:without|with no|have no|has no|missing) (?:an? |any |the )?date','(?:בלי|ללא|אין|חסר) תאריך'),()=>{if(!day)return false;part.where.push({kind:'empty',field:day,empty:true})})

  // Per what?
  const group=(f:Field)=>{if(several(f))return ' \u00b7 ';if(part.by&&part.by!==f||part.every)return false;part.by=f;grouped=true;return ' \u00b7 '}
  s.take(re('(?:(?:per|by|for each|for every|in each|each|every|for all) )(?:the |single |calendar )?(month|quarter|year|day|date)s?|an? (month|quarter|year|day)(?= *[?.!,]| *$| on average| in total)|month(?:ly)?(?= (?:totals?|sums?|breakdown|spending|expenses|overview))|(?:monthly|quarterly|yearly|daily)|month by month','(?:לכל|לפי|בכל|כל|פר|מדי|ל?פי) ה?(חודש|רבעון|שנה|יום|תאריך)|(?<=ממוצע[^?.]{0,40}[\\s])ל?(?:חודש|רבעון|שנה|יום)|חודש חודש|חודשי(?:ת|ים|ות)?|רבעוני(?:ת|ים)?|שנתי(?:ת|ים)?'),m=>{
    if(part.by)return false
    const w=m[0],own=periodColumn(shape,/quarter|רבעו/iu.test(w)?'quarter':/month|חודש/iu.test(w)?'month':!day&&/day|daily|יום/iu.test(w)?'day':undefined)
    if(own){part.by=own;grouped=true;return}
    if(!day){open({why:'column',choices:shape.fields.filter(f=>f.kind==='date').map(f=>f.name)});return}
    part.every=/quarter|רבעו/iu.test(w)?'quarter':/year|שנ/iu.test(w)?'year':/day|daily|date|יום|תאריך/iu.test(w)?'day':'month';part.by=day;grouped=true
  })
  // A column "Status" is also what says paid or open.
  if(paid?.kind==='text'&&/(?:status|state|סטטוס|מצב)/iu.test(paid.name))s.take(re('(?:per|by|for each|for every|in each|each|every|according to) (?:the )?(?:(?:payment|invoice|order) )?(?:status(?:es)?|states?)','(?:לכל|לפי|פר|בכל) ?ה?(?:סטטוס|מצב)(?: ה?תשלום)?'),()=>group(paid))
  s.take(new RegExp(L+'(?:(?:broken|split|grouped?|divided|sorted|sort)(?: \\S+)? (?:up |down |out )?)?(?:per|by|for each(?: of)?|for every|of each|of every|from each|from every|in each|in every|to each|to every|each|every|according to|for all|from all|to all|of all)(?: (?:the|single|individual|different|of the))* ('+C+')','giu'),m=>{
    const c=s.column(m[1]);if(c.field.kind==='number'&&!names(c.field))return false;return group(c.field)
  })
  s.take(new RegExp(L+'(?:'+P+'(?:חלוקה|מחולק(?:ת|ים)?|פילוח|פירוט|קיבוץ) )?ו?(?:לכל|לפי|פר|בכל|מכל|של כל|על כל|אצל כל|עבור כל|מאת כל|כל אחד מ|כל אחת מ|כל)(?: ה)? ('+C+')','giu'),m=>{
    const c=s.column(m[1]);if(c.field.kind==='number'&&!names(c.field))return false;return group(c.field)
  })

  // "Compare the suppliers", "a ranking of the suppliers": one number for each.
  s.take(new RegExp(L+'(?:compare|rank|ranking of|(?:comparison|distribution)(?: of| between)?)(?: (?:all|the|our|my|these|different|of the))* ('+C+')|'+L+'(?:'+P+'(?:השווה|להשוות|תשוו[הי]|השווא[הת]|תדרגי?|לדרג|דירוג|התפלגות|פילוח))(?: (?:בין|של|את|כל))*(?: ה)? ('+C+')','giu'),m=>{
    const c=s.column(m[1]??m[2]);return c.many&&c.field.kind==='text'&&!c.field.flag&&!part.by?group(c.field):false
  })
  const each=s.take(re('(?:(?:to|for|from|at|with|of|by|in|per) )?(?:each|every)(?: (?:single )?one)?(?: of (?:them|these|those|it))?','(?:של |על |אצל )?כל אח(?:ד|ת)(?: (?:מהם|מהן|מאלה))?'))
  s.take(re('distribution of(?: the)?','(?:התפלגות|פילוח)(?: של)?(?: ה)?'),()=>part.by?' ':false)
  s.take(new RegExp(L+P+'לפי (?=ה? ?(?:סכום|סך|סהכ|עלות|('+C+')))','giu'),m=>!m[1]||s.column(m[1]).field.kind==='number'?' ':false)

  // "Which month was the most expensive?"
  const limited=part.where.some(c=>c.kind==='number'&&c.text)
  const period=periodColumn(shape,'month')??periodColumn(shape,'quarter'),ranks=limited||s.has(re('(?:'+superlatives.max+'|'+superlatives.min+'|most|least|fewest)','(?:הכי|ביותר)'))
  const countOf=(x:string)=>new RegExp(N,'u').test(x)?Number(s.number(x.trim()).value.units):numberWords.get(x.trim().replace(/^ה/u,''))
  const someNumber='('+N+'|'+[...numberWords.keys()].join('|')+')'
  const per=(m:RegExpMatchArray)=>{
    const unit=/quarter|רבעו/iu.test(m[0])?'quarter':/year|שנ/iu.test(m[0])?'year':/day|יום|ימים/iu.test(m[0])?'day':'month',own=periodColumn(shape,unit)
    if(own)part.by=own
    else if(day){part.every=unit;part.by=day}
    else return false
    return ' \u00b7 '
  }
  // One piece has a price, and all of them together a total: "What does a chair cost?", "Which item is the cheapest?"
  const price=shape.fields.find(f=>f.role==='price'&&f.kind==='number')??cost,ofItem=!!price&&part.where.some(c=>c.kind==='is'&&c.field.role==='item')&&!s.rows.length
  const dear=!!price&&s.has(re('(?:most|least) (?:expensive|costly)|cheapest|priciest|costliest|dearest','(?:הכי )?(?:יקר|זול)(?:ה|ים|ות)?(?: ביותר)?'))
  const adding=s.has(re(totals+'|together|altogether|in all|overall|add(?:ed)?(?: up)?','ביחד|יחד|בסך|'+totals+'|(?:ת|ל)?(?:חבר|סכם)'))
  const sole=part.where[0],priced=!!cost&&!adding&&part.where.length===1&&sole.kind==='is'&&sole.field.own&&!sole.not&&s.has(re('how much','כמה'))||ofItem&&!part.where.some(c=>c.kind==='flag')&&!adding&&
    (s.columns.some(c=>c.field===price)||s.has(re('how much|what'))&&s.has(/(?<!\p{L})(?:do|does|is|are) (?:(?:an?|one|the|single|each) )*\u00b7/iu)||s.has(re('','עולה|עולים|עולות')))
  // "the highest total purchase amount" is about the sum, not about one purchase.
  s.take(new RegExp('(?<=(?<!\\p{L})(?:total|overall|combined|aggregate) )'+M+' (?=(?:amounts?|values?|sums?|volumes?|costs?|spend(?:ing)?)(?!\\p{L}))','giu'),()=>' ')
  // The best customer is the one with the largest sum. A supplier or a month is good in other ways.
  s.take(new RegExp(L+'best(?: (?:selling|sold|paying))? (?='+C+')','giu'),m=>['customer','item'].includes(s.column(s.text[m.index!+m[0].length]).field.role??'')?'largest ':false)
  let given=false,topped=false
  const plainWhat=s.has(/^[^\p{L}]*(?:and |ו)?(?:what|מה)(?!\p{L})/iu)
  const first=(x:string|undefined,low?:boolean)=>{const k=x?countOf(x):undefined;if(x&&(!k||k>100))return false;given||=!!k;part.top={count:k??part.top?.count??1,low};return true}
  const units='(?:months?|quarters?|years?|days?)',unitsHe='(?:חודש(?:ים)?|רבעו(?:ן|נים)|שנ(?:ה|ים)|י(?:ום|מים))'
  if((day||period)&&!part.by&&ranks)s.take(new RegExp(L+'(?:(?:in |on )?(?:which|what) (?:'+someNumber+' )?'+units+'|'+P+'(?:איזה|איזו|אילו) (?:'+someNumber+' )?'+unitsHe+')'+R,'giu'),m=>{const n=m[1]??m[2];return n&&!first(n)?false:per(m)})
  // "The most expensive month", "top 3 months".
  if((day||period)&&!part.by)s.take(new RegExp('(?<=(?<!\\p{L})(?:'+superlatives.max+'|'+superlatives.min+'|top|top '+someNumber+') )'+units+R+
    '|'+L+'ה?'+unitsHe+'(?= (?:הכי (?:'+tall+'|'+low+')|ה?(?:'+tall+'|'+low+') ביותר|ה?מוביל))','giu'),m=>per(m)&&' ')

  // The first ones: "which customer bought the most", "the three largest", "top 5 suppliers".
  s.take(new RegExp(L+'(?:(?:the|our|my) )*(?:top|טופ)(?: '+someNumber+R+'|(?= (?:ה )?(?:'+M+'|'+C+')|'+(part.by?' ':'(?!)')+'))','giu'),m=>{if(!first(m[1]))return false;topped=true;return ' '})
  if(ranks)s.take(new RegExp('(?<=(?<!\\p{L})(?:which|what|the|our|my|אילו|איזה|אלו|מהם|מהן|מי|את) )'+someNumber+' (?=(?:ה )?(?:'+M+'|'+C+'))','giu'),m=>first(m[1])&&' ')
  const lead=(low:boolean,m:RegExpMatchArray)=>{if(!first(m.slice(1).find(x=>x),low))return false;op(low?'min':'max');return ' '}
  // "the highest average" is an average, and not the highest amount.
  const mean='(?:averages?|avg|mean)',meanHe='ממוצע(?:ים|ות)?',tallMean=s.has(re('(?:'+superlatives.max+'|'+superlatives.min+') (?:'+C+' )?'+mean,'(?:ה )?'+meanHe+' (?:'+C+' )?(?:ה ?)?(?:הכי '+tall+'|הכי '+low+'|'+tall+' ביותר|'+low+' ביותר)'))
  // "The largest amount in the sales" is one, "the invoices with the largest amount" are several rows.
  const amountWord='('+C+'|(?:amount|sum|total|value|figure)s?|סכומים|סכום|ערכים|ערך)'
  const topAmounts=[...s.text.matchAll(new RegExp('(?:'+superlatives.max+'|'+superlatives.min+') '+amountWord+R+'|'+L+P+amountWord+' '+P+'(?:הכי (?:'+tall+'|'+low+')|(?:'+tall+'|'+low+') ביותר)','giu'))]
    .filter(m=>!new RegExp(M,'u').test(s.text.slice(0,m.index))).map(m=>m[1]??m[2]).map(w=>new RegExp(C,'u').test(w)?s.column(w).many:/s$|ים$/iu.test(w))
  s.take(new RegExp(L+'(?:the )?(?:'+someNumber+' )?(?:'+superlatives.max+')'+R,'giu'),m=>lead(false,m))
  s.take(new RegExp(L+'(?:the )?(?:'+someNumber+' )?(?:'+superlatives.min+')'+R,'giu'),m=>lead(true,m))
  const tallest=(w:string,extra:string)=>new RegExp(L+P+'(?:(?:'+someNumber+') )?((?:ה )?(?:'+M+'|'+C+') )?(?:'+P+'(?:הכי '+w+'|'+w+' ביותר|'+extra+'))'+R+'|'+L+P+someNumber+' ((?:ה )?(?:'+M+'|'+C+')) ה'+w+R,'giu')
  const ahead=(low:boolean)=>(m:RegExpMatchArray)=>{
    if(!first(m[1]??m[3],low))return false
    op(low?'min':'max')
    return ' '+(m[2]??m[4]??'')+' '
  }
  s.take(tallest(tall,'מקסימום|מקסימלי(?:ת|ים|ות)?|מרבי(?:ת)?|מוביל(?:ה|ים|ות)?'),ahead(false))
  s.take(tallest(low,'מינימום|מינימלי(?:ת|ים|ות)?|מזערי(?:ת)?'),ahead(true))
  let most:'amount'|'rows'|undefined
  const ends_=new Set<boolean>()
  s.take(/(?<!\p{L})(?:got|gets|received|receives|earned|earns|קיבל(?:ה|ו)?|הרוויח(?:ה|ו)?) (?=(?:the )?(?:most|least)(?!\p{L})|הכי )/giu,()=>' ')
  s.take(new RegExp(L+'(?:the )?(most|least|fewest)(?:(?: \\u00b7)* ('+M+')| (?:money|of all))?'+R+'|'+L+P+'הכי (הרבה|מעט|פחות)(?: ('+M+')| כסף)?','giu'),m=>{
    const low=/least|fewest|מעט|פחות/iu.test(m[1]??m[3]);most=m[2]??m[4]?'rows':'amount';part.top={count:part.top?.count??1,low};ends_.add(low);return ' \u00b7 '
  })
  if(topped&&!most&&!part.ops.some(o=>o==='max'||o==='min'))op('max')
  // "The first three rows" stand first in the file. "The last invoice" may be the newest one, so only plain rows have a last one.
  let cutSaid='',inside=false
  const cut=(end:boolean,x:string|undefined,mark:string,said:string)=>{
    const r=s.row(mark),n=x?countOf(x):undefined
    // "Which of the first ten are paid?" chooses among them, and "the first one from Bezeq" is the first of his.
    inside=/(?<!\p{L})(?:of|among|from|out of|in|within|for|מתוך|מבין|מ|ב|של)(?: (?:the|all|ה))* *$/iu.test(s.text.slice(0,s.text.indexOf(said)))||/^[ושכ]{0,2}[במ]/u.test(r.text)&&!new RegExp('^[ושכ]{0,2}(?:'+rowNouns.join('|')+')$','iu').test(r.text)
    cutSaid=said.replace(/[\ue000-\ue4ff]/gu,'').trim()
    if(!r||x&&(!n||n>100)||end&&!/^(?:the )?(?:rows?|lines?|entry|entries|records?)$|שור(?:ה|ות)|רשומ(?:ה|ות)/iu.test(r.text))return false
    part.cut={count:n??(r.many?5:1),end};op('list');return true
  }
  s.take(new RegExp(L+'(?:(?:the|our|my) )*(first|last) (?:'+someNumber+' )?('+M+')','giu'),m=>cut(/last/iu.test(m[1]),m[2],m[3],m[0])&&' ')
  s.take(new RegExp(L+'(?:'+someNumber+' )?(?:ה )?('+M+') ה?(ראשונ|אחרונ)(?:ה|ים|ות)'+R,'giu'),m=>cut(m[3]==='אחרונ',m[1],m[2],m[0])&&' ')

  // What to calculate.
  s.take(new RegExp('(?<='+C+' )הכולל(?:ת|ים|ות)?'+R,'giu'),()=>{op('sum');return ' '})
  s.take(re('(?:on )?averages?|avg|(?:the |arithmetic )mean(?= (?:of|value|amount|total)| *[?.]| *$)|mean (?:value|amount)','ממוצע(?:ת|ים|ות)?'),m=>{op('average');return /^ו/u.test(m[0])?' ו \u00b7 ':' \u00b7 '})
  let unsure=false
  const how=(m:RegExpMatchArray)=>{
    const x=m[1]
    if(!x){op('count');return}
    // An invoice that is in the table twice is one of the "different" ones.
    const apart=/(?<!\p{L})(?:different|distinct|unique|separate)(?!\p{L})|(?<!\p{L})(?:שונ|ייחודי)/iu.exec(m[0])?.[0],mine=new RegExp(C,'u').test(x)?s.column(x).field:shape.fields.find(f=>f.role==='document')
    if(apart&&(!mine||mine.role==='document'||mine.own)){if(!mine){dropped.push(apart);op('count');return}part.field=mine;op('values');return}
    if(new RegExp(C,'u').test(x)){
      const f=s.column(x).field
      // "How many people are there?" asks for a number, also when two columns hold one.
      if(several(f)){unsure=true;return}
      // "How many lots?" with a column "Lot": 1, 2 and 3 are names.
      if(f.kind==='number'&&!names(f)&&!(s.column(x).many&&f.whole&&f.own&&!f.role)){part.field=f;op('sum')}
      else if(f.kind==='number'||names(f)||f.role==='document')op('count')
      else{part.field=f;op('values')}
    }else op('count')
  }
  s.take(new RegExp(L+'(?:how many times|'+P+'כמה (?:פעמים|כאלה|כאלו))'+R,'giu'),()=>op('count'))
  s.take(re('quantity of (?='+M+')'),()=>{op('count')})
  s.take(new RegExp(L+'(?:how many|(?:the )?number of|count(?: up)?(?: of)?)(?: (?:the|different|distinct|unique|separate|of|these|those|all|other|single|individual))*(?: ('+C+'|'+M+'))?'+R,'giu'),how)
  s.take(new RegExp(L+P+'(?:כמה|מספר ה?|כמות ה?|תספור(?: את)?(?: ה)?|תספרי(?: את)?(?: ה)?|ספור(?: את)?(?: ה)?|לספור(?: את)?(?: ה)?|ספירת) ?('+C+'|'+M+')(?: (?:שונ(?:ים|ות)|ייחודי(?:ים|ות)))?','giu'),m=>{
    const x=m[1],row=new RegExp(M,'u').test(x)?s.row(x):undefined,c=row?undefined:s.column(x)
    // "how much were the expenses" and "how many expenses".
    if((row?.the??c?.the)&&/כמה/u.test(m[0])||row&&!row.many||c&&!c.many&&!(c.field.kind==='number'))return false
    return how(m)??' \u00b7 '
  })
  s.take(new RegExp(L+P+'כמה מ ?(?:בין |תוך )?(?:ה )?('+M+')','giu'),()=>{op('count');op('sum')})
  // "How many are open, and for what amount?"
  if(part.ops.includes('count')&&main&&s.has(re('(?:and|,) (?:for |of |with |at |in )?(?:what|which|the|their|its)(?: (?:total|aggregate|combined|overall|whole))? (?:amounts?|sums?|values?)','ו ?(?:ב ?)?(?:איזה |מה |ה ?)?(?:סכומ?(?:ים|ם)?|סכום|שווי)')))op('sum')
  const listedSum=s.has(new RegExp('(?:'+totals+') ?(?:,|and|&|ו) ?(?:the )?\\u00b7|\\u00b7 ?(?:,|and|&) ?(?:the )?(?:'+totals+')|\\u00b7 ו'+totals,'giu'))
  const worth=s.has(re('worth','שוו(?:ה|ים|י)'))
  const adds=s.take(re('worth|what (?:is|are|was|were) (?:the|their|its)(?: total| whole| overall)? (?:amounts?|values?)(?= *[?.!,]| *$| of)|how much|what(?= (?:do|did|does|have|has|will|would|are|were) (?:[^?.]* )?(?:spend|spent|spending|cost|costs|pay|paid|owe|earn|earned|sell|sold|charged?|receive|received)(?!\\p{L}))|(?:please )?(?:add|adding|added)(?: \\S+){0,4}? (?:up|together)|(?:add|sum)(?: (?:it|them|these|this|that|those|all))? up|sum(?: up)?|summed(?: up)?|altogether|together|combined|in all|in total|(?:grand |overall |sub)?totals?|sums?',
    'כמה|מה(?= (?:הוצא|שילמ|שילם|קני|קנה|קנתה|מכר|עלה|עלו|עלתה|קיבל|הרוו|חייב|אנחנו חייב)\\p{L}*)|סך(?: ה?כו?ל)?|סהכ|ביחד|יחד|יחדיו|סכומ?ם?|סכום|סכומים|סכומי|תסכמ?ם?(?:י|ו)?|לסכם|סכמ?ם?|תחבר(?:י|ו)?|לחבר|חבר|חיבור|סיכום|בסך(?: ה?כו?ל)?'))
  if((adds||came||listedSum)&&!part.ops.some(o=>o!=='check')&&!most||listedSum)op('sum')
  else if(adds&&part.ops.includes('count')&&s.has(re('together|altogether')))op('sum')

  const besides=s.take(re('(?:what|how) about','מה (?:עם|לגבי|בנוגע ל|ביחס ל)'),()=>' ')
  // Which column is it about, and which rows are shown?
  const asked=s.has(re('which|what|who|whom|whose|list|show|name|names','איזה|איזו|אילו|אלו|מה|מי|מהם|מהן|רשימ(?:ה|ת)|תראה|תראי|הצג|תציג|תפרט|פרט|פירוט'))
  const deals=s.has(re('spen(?:d|ds|t|ding)|pa(?:y|ys|id)|ow(?:e|es|ed)|buys?|bought|sells?|sold|orders?|ordered|costs?|charged?|charges|gets?|got|receives?|received|earn(?:s|ed)?','הוצי(?:א|אה|או)|שילמ(?:ה|ו|נו)|שילם|קנ(?:ה|תה|ו|ינו)|מכר(?:ה|ו|נו)?|הזמי(?:ן|נה|נו)|חייב(?:ת|ים)?|עלה|עולה|עלו|קיבל(?:ה|ו|נו)?|גבה|גבתה|גבו|הרוויח(?:ה|ו)?'))
  const alone_=/^[^\p{L}\p{N}\ue000-\ue4ff]*(?:and |so )?(?:(?:from |by |for |to |of )?(?:who|whom|whose)(?: (?:is|are|was|were|did|does|do))?(?: (?:it|that|this|they|those|these|them|one|ones|he|she|the \ue400|\ue400))*(?: (?:from|by|for|to|belong to|come from|sent by))?|ו?(?:מ|ל|של |על )?מי(?: (?:זה|זאת|זו|הן|הם|היא|הוא|אלה|אלו|\ue400))*(?: (?:שלח|שייך|שייכת|שייכות|הגיע|הגיעה|הגיעו|קיבלנו)(?: (?:אותה|אותן|אותו|אותם|את זה))?)?)[^\p{L}\p{N}\ue000-\ue4ff]*$/iu.test(s.text)
  const who=s.take(re('who(?: is it| was it| are they)? from|from who(?:m)?|by who(?:m)?|for who(?:m)?|who|whom','(?:מ|ל|של )?מי'))
  const mentions=[...s.text.matchAll(new RegExp(C,'gu'))].map(m=>s.column(m[0]))
  s.take(new RegExp(C,'gu'),()=>' \u00b7 ')
  for(const {field,many,text} of mentions){
    if(several(field))continue
    if(field.kind==='number'&&!names(field)){
      if(part.field&&part.field!==field)open({why:'column',choices:[part.field.name,field.name]})
      part.field=field
    }else if(names(field)||field.role==='document'||field.kind==='date')continue
    else if(!part.by&&!part.ops.length&&!part.where.length&&many&&!part.top){part.field=field;op('values')}
    else if(!part.by&&(part.top&&(most||part.ops.some(o=>o==='max'||o==='min'))||asked&&!part.ops.length||asked&&many)){detail=!part.ops.length&&!part.where.length&&!part.top;part.by=field}
    else if(!many&&part.by!==field)single??=text
  }
  // "How much is the stock worth?" is about money, and not about the pieces.
  if(worth&&part.field?.role==='quantity')part.field=amount()
  // "Who are you?" and "Who can see this?" are no questions about the table.
  const p=party(shape),nobody=who&&!part.ops.length&&!part.where.length&&!part.top&&!deals&&!alone_
  // "Who has the highest total?" is about people, "Who sent the largest invoice?" about one row.
  const oneRow=[...s.text.matchAll(new RegExp(M,'gu'))].some(m=>!s.row(m[0]).many)||s.has(re('one','אחת|אחד'))
  if(who&&!nobody&&!part.by&&!(part.ops.some(o=>o==='max'||o==='min')&&!most&&oneRow)){
    detail=!part.ops.length&&!part.where.length&&!part.top
    if(p)part.by=p
    else if(!detail)open({why:'column',choices:shape.fields.filter(f=>f.kind==='text'&&!f.flag).map(f=>f.name)})
  }
  const row=[...s.text.matchAll(new RegExp(M,'gu'))].map(m=>s.row(m[0])),alone=row.find(r=>r.the&&!r.many)
  const among=s.has(new RegExp(L+'(?:of|among|from)(?: (?:all|the|our|my|these|those))* '+M+'|'+L+'(?:מ|מכל|מבין|מתוך|מ כל) ?(?:ה )?'+M,'giu'))
  if(alone&&!part.where.length&&!part.top&&!part.by)single??=alone.text
  s.take(new RegExp(M,'gu'),()=>' ')
  // "The price including VAT" is the total of the list.
  if(part.lines){
    if(!part.ops.length)op('sum')
    if(price&&part.field===price)part.field=undefined
    if(part.ops.join()!=='sum'||part.where.length||part.by||part.top||part.cut)s.text+=lined+' '
  }
  // Prices are not added up unless somebody says so.
  if(price&&part.field===price&&!adding&&!part.top&&(!part.ops.length||part.ops.join()==='sum'))part.ops=['max','min']
  if(dear&&(!part.field||part.field===price)&&part.top&&!most&&(cost||part.by?.role==='item'||!part.by&&ofItem))part.field=price
  else if(priced&&!part.top&&!part.by&&(!part.field||part.field===price)&&part.ops.every(o=>o==='sum'||o==='list')){part.field=price;part.ops=['max','min']}
  if(part.ops.includes('values')&&part.ops.some(figure)){part.ops=part.ops.filter(o=>o!=='values');part.field=undefined;open({why:'column',choices:shape.fields.filter(f=>f.kind==='number'&&!f.own).map(f=>f.name)})}
  if(limited&&part.by&&!grouped&&!part.top&&!row.length){
    const limits=part.where.filter((c):c is Condition&{kind:'number'}=>c.kind==='number'&&!!c.text),field=limits[0].field
    if(limits.every(c=>c.field===field)&&(!part.field||part.field===field)){
      part.over=limits;part.field=field;part.where=part.where.filter(c=>!limits.some(x=>x===c));part.ops=part.ops.includes('average')?['average']:['sum']
    }else open({why:'column',choices:[...new Set([...limits.map(c=>c.field.name),...(part.field?[part.field.name]:[])])]})
  }
  if(most&&part.by){part.ops=part.ops.filter(o=>o!=='list'&&o!=='count');op(most==='rows'?'count':'sum')}
  else if(most&&!part.by)open({why:'column',choices:shape.fields.filter(f=>f.kind==='text'&&!f.flag&&!f.own).map(f=>f.name)})
  // "the biggest customer" is a sum, "the biggest invoice" is one row, "the highest invoice of a customer" too.
  const edge=!!part.top&&(!!most||part.ops.some(o=>o==='max'||o==='min')),two=ends_.size>1||part.ops.includes('max')&&part.ops.includes('min')
  if(edge&&part.by&&part.ops.includes('average')&&(!grouped||tallMean||most)){
    // "Which supplier has the highest average?"
    part.ops=['average']
  }else if(topped&&part.by&&part.ops.includes('count')&&!part.ops.includes('sum'))part.ops=['count']
  else if(grouped&&part.top&&!most&&part.ops.some(o=>o==='max'||o==='min')){
    // "the largest invoice per supplier" has one row for each.
    if(part.top.count>1)open({why:'before',choices:[]})
    part.top=undefined
  }else if(part.top&&!most&&part.by&&part.ops.some(o=>o==='max'||o==='min')){
    // With several rows for one supplier, "the highest tax" is that of the supplier. Prices and marks are not added up.
    if(part.field&&part.field===price&&part.by.role==='item'){/* the highest price of every item */}
    else if((!part.field||!part.by.own&&['total','amount','net','vat','quantity'].includes(part.field.role??''))&&!row.some(r=>!r.many))part.ops=part.ops.map(o=>o==='max'||o==='min'?'sum':o)
    else{part.by=undefined;part.top.rows=true}
  }else if(part.top&&part.ops.some(o=>o==='max'||o==='min'))part.top.rows=true
  else if(part.top&&!most&&!part.by){part.top.rows=true;op('max')}
  if(two&&part.top&&part.by&&!part.top.rows){
    // "The three largest and the two smallest suppliers" are two questions.
    if(given)open({why:'before',choices:[],apart:true})
    part.top.both=true
  }
  // "Our largest expenses" are several, "the largest of all expenses" is one.
  if(part.top?.rows&&!given&&(topAmounts.length?topAmounts[0]:!among&&row.some(r=>r.many)))part.top.count=5
  if(part.cut){
    if(begins)part.where=part.where.filter(c=>c.kind!=='flag')
    if(part.ops.some(o=>o!=='list')||inside&&part.where.length)s.text+=' '+cutSaid+' '
  }
  if(part.out){part.ops=part.ops.map(o=>o==='max'?'min':o==='min'?'max':o);if(part.top)part.top.low=!part.top.low}
  // "the average per month" is the average of the months, "the average invoice per month" one of the rows.
  const unit=part.every??(part.by&&(['month','quarter'] as const).find(u=>periodColumn(shape,u)===part.by))
  if(unit&&part.ops.includes('average')&&!part.top&&!row.some(r=>!r.many))part.spread=unit
  if(!part.ops.length&&part.by)op('sum')
  if(!part.ops.length&&(asked||row.length)&&part.where.length)op('list')
  if((asked||s.has(re('list','רשימה')))&&part.ops.length===1&&part.ops[0]==='sum'&&part.where.length&&!part.by&&!adds)op('list')
  if(flow&&!part.field&&part.ops.some(o=>figure(o)||o==='list'))part.field=flow
  asks=!!part.ops.length||adds||s.has(others)||/%/u.test(s.text)||unsure
  if(checking&&!part.ops.length&&!part.where.length)op('check')

  const wide=re('everything|whole|entire|all','הכול|הכל|כולם|כולן|כל ה').exec(s.text)?.[0].trim()
  // "Is INV-1018 paid?" is answered by its row.
  if(begins&&!part.ops.length&&part.where.some(c=>c.kind==='is'&&c.field.own&&!c.not)&&part.where.some(c=>c.kind==='flag')){part.where=part.where.filter(c=>c.kind!=='flag');op('list')}
  // "Are all invoices paid?" is answered by those that are not.
  if(begins&&wide&&(!part.ops.length||part.ops.join()==='list'))for(const c of part.where)if(c.kind==='flag'){c.yes=!c.yes;op('list')}
  if(!part.ops.length)s.take(re('where|for which|whose','שבהן|שבהם|כאשר|היכן ש'),()=>part.where.length?' ':false)
  s.take(/(?<!\p{L})(?:where|for which|whose|שבהן|שבהם|כאשר) (?=\u00b7)/giu,()=>' ')
  // "And which is the cheapest?" is about the suppliers before it, "what is the smallest amount?" about one row.
  const crown=edge&&!part.by&&!row.length&&!mentions.length&&!part.field&&part.ops.every(o=>o==='max'||o==='min')&&!(topAmounts.length&&plainWhat)
  const lost=[...dropped,...(still?[still]:[]),...(has?[has]:[]),...(who&&wide&&part.where.some(c=>c.kind==='flag')?[wide]:[])]
  return {part,doubt,crown,each,lost,person,refers,bare:!part.ops.length&&!!part.where.length&&(!asked||besides),only:(!asked||besides)&&!adds&&!part.by&&!part.top&&!part.cut&&!part.field&&part.ops.every(o=>o==='list'),wide:!!wide,asks,detail,named,single,row:begins&&!!pointed&&!part.ops.length&&part.where.every(c=>c.kind==='flag')}
}

/** A column with the name of the month or the quarter, in a table that holds one year. Over several years January stands for two months. */
const periodColumn=(shape:Shape,unit?:Period)=>unit&&shape.years.length<2?shape.fields.find(f=>f.kind!=='date'&&(unit==='month'?/^(?:month|חודש)$/iu:unit==='quarter'?/^(?:quarter|רבעון)$/iu:unit==='day'?/^(?:(?:week)?day(?: of (?:the )?week)?|יום(?: בשבוע)?)$/iu:/^$/u).test(tidy(f.name))):undefined
// "US", "IT", "Will" and "Expense" are small words and names at once. Written like the name in the table they are the name. In quotes findNames takes them as one.
const smallNames=new WeakMap<string[],{of:number,list:string[]}>()
const smallNamesOf=(values:string[])=>{
  let found=smallNames.get(values)
  if(found?.of!==values.length)smallNames.set(values,found={of:values.length,list:values.filter(v=>small.has(words(v).join(' '))||/^[A-Z]$/u.test(v))})
  return found!.list
}
// "US" and "IT" in capitals are names too when the table writes them in another way, and when it does not know them.
const codes:[code:string,said:string,same:RegExp][]=[
  ['us','U\\.? ?S(?:\\.|(?!\\p{L}))',/^(?:the )?(?:u\. ?s\.?|u\.? ?s\.? ?a\.?|united states(?: of america)?|america)$/iu],
  ['it','I\\.?T(?:\\.|(?!\\p{L}))',/(?<!\p{L})IT(?!\p{L})|^[Ii]nformation[ -][Tt]echnolog/u],
]
const codeNames=new WeakMap<string[],{of:number,list:string[][]}>()
const codeNamesOf=(values:string[],i:number)=>{
  let found=codeNames.get(values)
  if(found?.of!==values.length)codeNames.set(values,found={of:values.length,list:codes.map(([,,same])=>values.filter(v=>same.test(v.trim())))})
  return found!.list[i]
}
/** "US" for "united states", as the person wrote it. */
export const codeOf=(name:string)=>codes.find(([,,same])=>same.test(name)||same.test(name.toUpperCase()))?.[0].toUpperCase()
// The mark of a word that is a name here. It is a letter, so that no list of words knows the word any more.
const loud='\u02cc',unmarked=(w:string)=>!w.endsWith(loud)?w:w.length<4?w.slice(0,-1).toUpperCase():w[0].toUpperCase()+w.slice(1,-1)
/** open: a question, where a code that the table does not know was not understood. Other codes, as "BE", stand behind "in" or "from". */
function asCodes(text:string,texts:Field[],open:boolean){
  const mixed=/[a-zא-ת]/u.test(text),q='["\'“”״]?',behind='(?! ?-?(?:dollars?|usd|\\$)(?!\\p{L}))'
  for(const [i,[code,said]] of codes.entries()){
    const same=texts.some(f=>smallNamesOf(f.values).some(v=>v.toLowerCase()===code))
    const names=new Set(same?[code]:texts.flatMap(f=>codeNamesOf(f.values,i))),name=names.size===1?'"'+[...names][0].toLowerCase()+'"':open?code+loud:''
    if(!name)continue
    if(mixed)text=text.replace(new RegExp('(?<![\\p{L}\\p{N}])'+q+said+q+'(?![\\p{L}\\p{N}])'+behind,'gu'),name)
    text=text.replace(new RegExp('(?<=(?<!\\p{L})the )'+q+code+q+'(?![\\p{L}\\p{N}])'+behind,'giu'),name)
  }
  return open&&mixed?text.replace(/(?<=(?<!\p{L})(?:in|from|to|for|of|the|outside|except) )(?!US|IT)[A-Z]{2}(?![\p{L}\p{N}])/gu,w=>small.has(w.toLowerCase())?w+loud:w):text
}
const thing=/^(table|file|list|sheet|order|expense|cost)s?$/iu
// "this table" is the attached one, "how many tables" are those that were sold.
const thisOne='(?<!(?:this|that|the|these|my|our|your|attached|whole|entire|in|of|from) )'
const deed='(?:קנתה|קנה|שילמה|שילם|הזמינה|הזמין|רכשה|רכש|הוציאה|הוציא|קיבלה|מכרה|משלמת|תשלם)',opens='(?<=(?:^|[?.!,\\n]|(?<!\\p{L})(?:כמה|מה|האם|גם|מתי))\\s*)'
const shelly=new RegExp('(?<=(?<!\\p{L})(?:'+deed+'|חייבת|של|עם|אצל|עבור) )שלי(?!\\p{L})|'+opens+'שלי(?= (?:'+deed+'|חייבת)(?!\\p{L}))','gu')
const lee=new RegExp('(?<=(?<!\\p{L})(?:'+deed+'|של|עם|אצל|עבור) )לי(?=\\s*(?:$|[?.!,]|[בהמ]\\p{L}|עד ))|'+opens+'לי(?= '+deed+'(?!\\p{L}))','gu')
const called=/(?<=(?<![\p{L}\p{N}])([Dd]id|[Dd]oes|[Hh]as|had|[Ff]rom|by|[Ff]or|to|with|at|of|on|and|about|pay|paid|owed?|owes|gave|give|sent|sold|sell|charged?|via),? ["“'‘]?)[A-Z][a-z]+(?![\p{L}\p{N}-]| [\p{Lu}\d&])|(?<=\p{Ll} )(?:Will|Bill|Max)['’]s(?!\p{L})/gu
/** "Did Will buy", "from Max", "כמה קנתה שלי": everyday words that are names here, also when the table writes them longer or not at all. */
function asPeople(text:string,texts:Field[],open:boolean){
  const known=(w:string)=>texts.some(f=>f.values.includes(w))
  const name=(w:string,sure:boolean)=>{
    const found=[...new Set(texts.flatMap(f=>f.values.filter(v=>v.startsWith(w+' '))))]
    // "The whole name" is known already.
    return known(w)||found.some(v=>text.includes(v))?w:found.length===1?'"'+found[0].toLowerCase()+'"':open&&(found.length||sure)?w+loud:w
  }
  text=text.replace(shelly,w=>known(w)?'"'+w+'"':name(w,true)).replace(lee,w=>known(w)?'"'+w+'"':name(w,false))
  return text.replace(called,(m,front?:string)=>{
    const w=m.replace(/['’]s$/u,''),sure=/^(?:Will|Bill)$/u.test(w)||w==='Max'&&front!=='and'
    // "The sum of Total" and "Min and Max" are about columns, whatever they are called.
    return sure||front!=='of'&&front!=='and'&&small.has(w.toLowerCase())&&!texts.some(f=>words(f.name).includes(w.toLowerCase()))?name(w,sure):m
  })
}
/** One of the small words looks like a name: "in the US", "for IT", "expenses". */
export const maybeName=(text:string)=>text.search(shelly)>=0||text.search(lee)>=0||/(?<=\p{Ll} ["“'‘]?)(?:Bill|Max)(?!\p{L})/u.test(text)||[...text.matchAll(/\p{L}+/gu)].some(([w],i)=>small.has(w.toLowerCase())&&(/^[A-Z]{2,}$/u.test(w)||i>0&&w!=='I'&&/^[A-Z]/u.test(w)))||
  new RegExp('(?<!\\p{L})(?:the (?:us|it)|(?:order|expense)s?|'+thisOne+'(?:table|file|list|sheet)s?)(?!\\p{L})','iu').test(text)
function asNames(text:string,shape:Shape,open=false){
  const texts=shape.fields.filter(f=>f.kind==='text'&&!f.flag)
  for(const v of new Set(texts.flatMap(f=>smallNamesOf(f.values)))){
    const w=escaped(v),noun=thing.exec(v)?.[1].toLowerCase(),put=(p:string,flags='gu')=>{text=text.replace(new RegExp('(?<![\\p{L}\\p{N}"\'])'+p+'(?![\\p{L}\\p{N}"\'])',flags),'"'+v.toLowerCase()+'"')}
    if(noun)put((/^(?:table|file|list|sheet)$/u.test(noun)?thisOne:'')+noun+'s?','giu')
    else if(/^[A-Z]{2,}$/u.test(v)){
      if(/[a-z]/u.test(text))put(w)
      put('(?<=(?<!\\p{L})the )'+w,'giu')
    }else if(/^[A-Z]/u.test(v)&&v!=='I')put('(?<!(?:^|[.?!:]|\\n)\\s*)'+(v==='May'?'(?<!(?:in|since|until|till|from|during|before|after|by|of|and|or|for|to|-|last|next|this|through) )':'')+w)
    else if(/^[א-ת]/u.test(v))text=text.replace(new RegExp('(?<![\\p{L}\\p{N}"\'])(ו?[לבמכ])'+w+'(?![\\p{L}\\p{N}"\'])','gu'),(m,front:string)=>small.has(m)?m:front+'-"'+v+'"')
  }
  return asPeople(asCodes(text,texts,open),texts,open)
}
/** Words that belong together stand apart, and short forms are written out. */
/** "The total in invoices 2026.csv" asks for all rows, and not for those of 2026. */
function unnamed(text:string,names:string[]){
  for(const name of new Set(names)){
    const said=name.trim().split(/[\s_]+/u).map(escaped).join('[\\s_]+'),q='["\'“”״‘’`]?',file='(?:files?|tables?|sheets?|csv|spreadsheets?|workbooks?|ledgers?|datasets?)'
    if(!said)continue
    text=text.replace(new RegExp('(?<![\\p{L}\\p{N}])(?:(?:named|called|בשם) )?'+q+said+'\\.(?:csv|tsv|txt|xlsx|xlsm|xls)'+q+'(?![\\p{L}\\p{N}])','giu'),' ')
      .replace(new RegExp('(?<![\\p{L}\\p{N}])'+q+said+q+'(?=\\s+'+file+'(?!\\p{L}))','giu'),' ')
    if(/[\s\d_-]/u.test(name.trim()))text=text.replace(new RegExp('(?<=(?:'+file+'|קובץ|טבלה|טבלת|גיליון)\\s+(?:ה-?)?(?:(?:named|called|בשם)\\s+)?)'+q+said+q+'(?![\\p{L}\\p{N}])','giu'),' ')
  }
  return text
}
// "This bank statement" is the table, and not a word of the row "Bank fee".
const papers=(text:string)=>text.replace(/(?<!\p{L})(this|that|the|my|our|your|attached)((?: (?:attached|whole|entire|last|latest|new))?) (?:(?:bank|account|credit card|card) )?(?:statement|ledger|cash ?book)(?!\p{L})/giu,'$1$2 table')
  .replace(/(?<!\p{L})(?<!(?:in|on|from|to|into|of|at) )(my|our|the) bank account(?!\p{L})/giu,'$1 table')
  .replace(/(?<!\p{L})([ושהבלמכ]{0,2})(?:דף|דפי|תדפיס|פירוט) ה?(?:בנק|חשבון(?: ה?בנק)?|עו["״]?ש|תנועות)(?!\p{L})/gu,'$1טבלה')
const prepared=(text:string)=>' '+tidy(text.replace(/(?<=[\p{Ll}\p{Lo}\p{N},;:()|"“”'’*–—-]\s?)(?<!(?<![\p{L}\p{N}.,/-])(?:[012]?\d|3[01])(?:st|nd|rd|th)?(?: of)?\s+)May(?!\p{L}| (?:[012]?\d|3[01])(?!\d))/gu,'month of May').replace(/(?<![\p{L}\p{N}])(ו?(?:כש|ש)?[בלמהכ]|ו|ש)["״“”](?=[א-ת]{3}[^"״“”\n]{0,40}["״“”](?!\p{L}))/gu,'$1 "')).replace(/(?<![\p{L}\p{N}])(ו?(?:כש|ש)?[בלמהכ]|ו|ש)-(?=[\p{L}\d$€£₪"'])/gu,'$1 ').replace(/(on average|in total|בממוצע|בסך הכל|בסך הכול),/gu,'$1').replace(/n't\b/gu,' not').replace(/\bcannot\b/gu,'can not').replace(/\b(what|who|how|where|that|there|here|it)'s\b/gu,'$1 is').replace(/'(?:re|ve|ll|d|m)\b/gu,' ')+' '

const joins=/(?<=[.?!;])(?=\s|$)|\n+|,?\s+(?:and|then|and then|also|plus)\s+(?=(?:please |also |then )?(?:how|what|which|who|whose|add|sum|tell|list|show|count|give|calculate|check|name|is |are |do |does |did )\b)|,\s*(?=(?:how|what|which|who)\b)|[,\s]+ו(?=(?:כמה|מה|מהו|מהי|מי|איזה|איזו|אילו|תגיד|תגידי|תסכם|תסכמי|תחבר|תחברי|תראה|תראי|תבדוק|תבדקי|תספור|תספרי|תחשב|תחשבי|לאיזה|לאיזו|לכמה|האם|סכום|סהכ|סך)(?!\p{L}))/giu

// "What is in this table?" and "Summarize it", with nothing else in the message.
const whatIs=/^[^\p{L}\p{N}]*(?:(?:hi|hello|hey|please|can you|could you|so) )*(?:(?:summari[sz]e|describe|explain|sum up|tell me about|give me (?:a |an )?(?:short |quick |brief )?(?:summary|overview) of|(?:a |an )?(?:short |quick |brief )?(?:summary|overview)(?: of)?|show me|what(?: is|'s) (?:in|inside|on)|what do(?:es)? (?:this|the|it|that)|what do (?:you|i|we) (?:see|have) (?:in|here)) ?(?:in |of )?(?:this |the |my |our |that |it |attached |whole )*(?:table|file|list|sheet|spreadsheet|csv|excel|document|data)?(?: (?:contain|show|say|have|tell(?: us| me)?|about|here|for me|briefly|shortly|please|is about|in it))*|(?:(?:היי|שלום|בבקשה|אפשר|תוכל|תוכלי) )*(?:מה (?:יש|מופיע|כתוב|רואים|נמצא|מכיל(?:ה)?|אומר(?:ת)?)|תסכמ?ם?(?:י)?|סכם|סכמי|לסכם|תאר|תארי|לתאר|סיכום|סקירה|תן לי סיכום|תני לי סיכום|על מה|תסביר|תסבירי|הסבר)(?: (?:לי|לנו|קצר|קצרה|של|את|על|בקצרה|יש))* ?(?:[בהלש]{0,2}(?:טבלה|קובץ|גיליון|רשימה|נתונים|מסמך|אקסל))?(?: (?:הזה|הזאת|הזו|האלה|המצורף|המצורפת|בבקשה|בקצרה|לי|מכיל(?:ה)?|אומר(?:ת)?))*)[^\p{L}\p{N}]*$/iu
export const tableNouns=re('tables?|sheets?|spreadsheets?|files?|csv|excel|rows?|columns?|lists?','טבלה|טבלאות|גיליון|קובץ|אקסל|שורות|שורה|עמודה|עמודות|רשימה')
function findRows(s:Scan,shape:Shape){
  const [one,many]=rowNouns
  const add=(m:RegExpMatchArray,several:boolean)=>{const text=m[0].trim();s.rows.push({many:several,the:definite(text,several?many:one),text});return sign(4,s.rows.length-1)}
  // Payments are rows only where the table says nothing about what is paid.
  if(!payment(shape)||shape.names.some(n=>/payment|תשלום|תשלומים/iu.test(n)))s.take(re('(?:the )?payments','תשלומים'),m=>add(m,true))
  s.take(re('(?<=(?:which|what) )(?:amounts|sums)','(?<=(?:אילו|איזה|אלו) )סכומים'),m=>add(m,true))
  s.take(re('(?:the )?(?:'+many+')',many),m=>add(m,true))
  s.take(re('(?:the )?(?:'+one+')',one),m=>{if(/^order$/iu.test(m[0])&&/in $/iu.test(s.text.slice(0,m.index)))return false;return add(m,false)})
}
/** One piece of a text about the table, as the guard of the answers reads it. */
export type Token=({kind:'name',field:Field,values:string[]}|{kind:'column',field:Field,many:boolean}|{kind:'number',value:Exact,money:boolean}|
  {kind:'time',span?:Span}|{kind:'rows',many:boolean,the:boolean}|{kind:'word'})&{text:string}
export function tokens(text:string,shape:Shape,now=new Date()):Token[]{
  // A question loses the comma behind "in total". In an answer another part of the sentence begins there.
  text=papers(unnamed(text,shape.names)).replace(/(?<=in total|on average|בממוצע|בסך הכל|בסך הכול),/giu,' ,')
  const s=new Scan(prepared(asNames(text.replace(/[\ue000-\uf8ff]/gu,' '),shape)))
  findNames(s,shape)
  const found=credits(shape)
  if(found)s.take(re('credits?(?: (?:notes?|memos?))?|refunds?',credit),m=>{s.values.push({...found,text:m[0].trim()});s.rows.push({many:true,the:false,text:''});const a=sign(1,s.values.length-1),b=sign(4,s.rows.length-1);return a&&b&&a+b})
  findColumns(s,shape);findTimes(s,/[א-ת]/u.test(text),now);findRows(s,shape);findNumbers(s)
  const field=(f:Field)=>f.name.startsWith('\0')?shape.fields.find(x=>x.index===f.index)??f:f
  return (s.text.match(/[\ue000-\ue4ff]|[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’]*|[^\s\p{L}\p{N}\u00b7]/gu)??[]).map((w):Token=>{
    const name=s.value(w),column=s.column(w),number=s.number(w),time=s.time(w),row=s.row(w)
    return name?{kind:'name',field:field(name.field),values:name.values,text:name.text}:column?{kind:'column',field:field(column.field),many:!!column.many,text:column.text}:
      number?{kind:'number',value:number.value,money:number.money,text:number.text}:time?{kind:'time',span:time.day?.[0]===0?undefined:settle(time,shape),text:time.text}:
      row?{kind:'rows',many:row.many,the:row.the,text:row.text}:{kind:'word',text:w}
  })
}
// A request for a text. For whom it is, is no condition.
const texts=/(?<!\p{L})(?:writ(?:e|ing)|draft|compose|prepare|create|make|send|explain|describe|summar\p{L}+|translate|overview|report|notes?|letter|e-?mail|mail|message|reply)(?!\p{L})|(?<!\p{L})[ושהבלמכ]{0,2}(?:ת?כתו?ב(?:י|ו)?|לכתוב|תכינ?ן?י?|הכן|להכין|ת?נסחי?|לנסח|ת?סבירי?|תסביר|הסבר|להסביר|תסכמ?ם?י?|סכם|לסכם|תארי?|תתארי?|תשלחי?|לשלוח|מכתב|מייל|אימייל|הודע[הת]|סיכום|דוח|הערה)(?!\p{L})/iu
const wholeTable='(?:this|that|the|my|our|attached|whole|entire) (?:table|file|list|sheet|spreadsheet|data)(?!\\p{L})|(?:טבלה|קובץ|גיליון|רשימה)(?!\\p{L})'
const people='(?:accountant|bookkeeper|partner|boss|manager|wife|husband|team|colleagues?|landlord|landlady|lawyer|assistant|secretary|board|staff|family|friends?|brother|sister|father|mother|parents|son|daughter|investors?|shareholders?|neighbou?rs?|tenants?|tax (?:advisor|consultant|office))'
/** "A summary for my accountant", where "Accountant" is a kind of cost too. A supplier or a customer stays a condition,
 * and so does "to my accountant about his invoices". How many names are none. */
function forWhom(s:Scan):number{
  let gone=0
  const stop='(?:about|with|that|which|who|on|in|as|and|or|of|from|to|for|regarding|concerning|so|because|asking|saying|is|are|was|were|has|have)(?!\\p{L})'
  const own=(m:RegExpMatchArray)=>{
    const front=s.text.slice(0,m.index),from=Math.max(...['.','?','!','\n',';'].map(x=>front.lastIndexOf(x)))+1,behind=s.text.slice(m.index!+m[0].length),end=behind.search(/[.?!\n;]/u),sentence=s.text.slice(from,m.index!+m[0].length+(end<0?behind.length:end))
    return !texts.test(sentence)||/(?<!\p{L})(?:how (?:much|many)|which|what(?: is| was| are| were|'s)|[ושהבלמ]{0,2}(?:כמה|מה|איזה|איזו|אילו))(?!\p{L})/iu.test(sentence)||
      /^[^.?!\n]*(?<!\p{L})(?:(?:his|her|their|its|he|she|they) (?:\p{L}+ ){0,3}(?:invoices?|bills?|payments?|orders?|costs?|fees?|amounts?|totals?|expenses?|charges?|debts?|sent|billed|charged|cost|owes?)|של(?:ו|ה|הם|הן))(?!\p{L})/iu.test(behind)
  }
  const money=/(?:payments?|paid|pay|transfers?|transferred|money|ow(?:e|ed)|costs?|expenses?|spent|spending|invoices?|bills?|תשלומים|תשלום|שילמנו|שילמתי|שולמו?|העבר(?:ה|ות|נו)|הוצא(?:ה|ות|נו)|חשבוני(?:ת|ות)|עלויות|עלות|חוב(?:ות)?) *$/iu
  s.take(new RegExp(L+'(?:to|for|with) (my|our|his|her|their|the|an?) ((?:(?!'+stop+')[\\p{L}\'’-]+ )?)('+V+')((?: (?!'+stop+')[\\p{L}\'’-]+)?)','giu'),m=>{
    const {field,text}=s.value(m[3]),mine=/^(?:my|our)$/iu.test(m[1]),person=mine&&new RegExp('^'+people+'$','iu').test((m[2]+text).trim())
    if(own(m)||!person&&(parties.includes(field.role!)||field.own||money.test(s.text.slice(0,m.index))&&!(mine&&m[4])))return false
    gone++;return ' '
  })
  s.take(new RegExp('('+V+')(?: (?:שלי|שלנו)(?!\\p{L}))?','gu'),m=>{
    const {field,text,values}=s.value(m[1])
    if(!/^ל/u.test(text)||values.some(v=>/^ל/u.test(v))||parties.includes(field.role!)||field.own||own(m)||money.test(s.text.slice(0,m.index))||/(?<!\p{L})(?:מחוץ|פרט) *$/u.test(s.text.slice(0,m.index)))return false
    gone++;return ' '
  })
  return gone
}
/** "How much did we sell?" is not about what came back, and "what is the total?" is about all rows. */
export const traded=/(?<!\p{L})(?:s[eo]ll(?:s|ing)?|sold|sales?|revenues?|turnover|incomes?|earn(?:s|ed)?|invoiced|billed|spen[dt]|spending|expenses?|bought|buys?|purchased?|ordered|received?|(?:came|bring|brought|took) in|(?:we|i|they) (?:invoice|bill|charge|order))(?!\p{L})|(?:מכר|מכיר|הכנס|מחזור|קנה|קנו|קנתה|קנינו|קניתי|רכש|הוצא|הוציא|הזמנו|הזמינ|קיבלנו)\p{L}*/iu
/** "How many did we sell?" leaves them out too, "how many orders did we receive?" counts them all. */
const dealt=/(?<!\p{L})(?:s[eo]ll(?:s|ing)?|sold|sales?|bought|buys?|purchased?)(?!\p{L})|(?:מכר|מכיר|קנה|קנו|קנתה|קנינו|קניתי|רכש)\p{L}*/iu
/** Reads one message. before: the last part of the message before it, for "and how much of that". */
export function readQuestion(text:string,shape:Shape,before?:Part,now=new Date()):Reading{
  // The point of "incl. VAT" does not end the question.
  text=papers(unnamed(text,shape.names)).replace(/(?<!\p{L})(incl|excl)\.(?= ?\p{L})/giu,'$1 ')
  if(text.length<120&&whatIs.test(tidy(text))&&(tableNouns.test(tidy(text))||!before))return {parts:[{ops:['overview'],where:[]}],left:[],asks:true,about:true,named:false,wide:true}
  const s=new Scan(prepared(asNames(text.replace(/[\ue000-\uf8ff]/gu,' '),shape,true)))
  const hebrew=/[א-ת]/u.test(text),loose=texts.test(text)&&new RegExp(wholeTable,'iu').test(tidy(text))
  findNames(s,shape)
  const named=s.values.filter(v=>!v.field.flag).length>forWhom(s)
  // "So far" chooses rows when the table goes on after today.
  if(shape.last&&shape.last>dayOf(now))s.take(re('so far|to date|by now|(?:up )?(?:until|till|to) now|(?<=(?:we|i|they|you|he|she) )already(?= (?!paid|pay|settled)\\p{L}+)|(?<=(?:spen[dt]|bought|sold|earned|received|invoiced|billed|ordered) (?:[^?.!,]{1,30} )?)already','עד (?:היום|עכשיו|כה)|כבר(?= (?:הוצאנו|הוצאתי|קנינו|מכרנו|קיבלנו|הזמנו))|(?<=(?:הוצאנו|הוצאתי|קנינו|מכרנו|קיבלנו|הזמנו) )כבר'),()=>hebrew?' עד היום ':' until today ')
  else s.take(re('','עד היום'))
  for(const p of around)s.take(p)
  s.take(form,()=>' ')
  // "סכום כולל" is the total, "סכום כולל משלוח" the one with the delivery.
  s.take(re('','(?<=סכום )ה?כולל'),m=>{
    const next=s.text.slice(m.index!+m[0].length).trim().replace(/^את /u,''),name=/^[\ue100-\ue1ff]/u.test(next)?s.value(next[0]):undefined
    return (name?!/^[בלמש]/u.test(name.text)||name.values.some(v=>v.startsWith(name.text[0])):addsUp(next.split(/[ ?.!,]/u)[0]))?false:' '
  })
  s.take(hebrew?re('','עברית'):re('in english'))
  const drawn=s.take(chart,()=>' ')
  // "How many orders did Dana place?"
  s.take(new RegExp('(?<='+V+' |(?<!\\p{L})(?:we|they|he|she|you|i|customers?|clients?) )placed?'+R,'giu'),()=>' ')
  findColumns(s,shape)
  findTimes(s,hebrew,now)
  // "נכון להיום" is as of today, and no question about right and wrong.
  s.take(new RegExp(L+'נכון (ל )?(?='+D+')','giu'),m=>m[1]||/^\s*ל/u.test(s.time(s.text[m.index!+m[0].length]).text)?' as of ':false)
  s.take(new RegExp(L+'(ו)?(?:אצל|עבור|מאת|מול) (?=(?:ה )?[\\ue000-\\ue1ff\\ue300-\\ue3ff])','gu'),m=>(m[1]??'')+' של ')
  findRows(s,shape)
  s.take(new RegExp('(?<='+M+' )(?:(?:that|which) (?:is|are|was|were|have been|has been) )?(?:(?:found|recorded|listed|registered|contained|included|provided|associated)(?= (?:in|by|from|with|to|on|for) | *[.,?!]| *$)|(?:issued|sent|received|made|placed)(?= (?:by|from|to) ))|(?<='+M+' )where(?= )','giu'),()=>' ')
  s.take(re('one\'s'),()=>' one is ')
  s.take(new RegExp(L+'among (?=(?:(?:all|the|our|my|these|those) )*'+M+')','giu'),()=>' of ')
  s.take(new RegExp(L+'(?:files?|tables?|lists?|sheets?|(?:קובץ|טבלת|טבלה|רשימת|רשימה|גיליון)(?= (?:של |ה )*'+M+')) (?:(?:of|with|for) )?(?:(?:the|our|my|all|של|ה) )*'+M+'(?= *[?.!,]| *$|(?<=['+'א-ת'+'][^,?.!]*))|'+M+' (?=(?:files?|tables?|sheets?|spreadsheets?|csv)(?!\\p{L}))','giu'),m=>/^(?:lists?)/iu.test(m[0])?false:' ')
  s.take(new RegExp('(?<='+M+' (?:(?:that|which) )?)(?:with|have|has|having) (?:an? |the )?(?:(?:total|combined) )?(?:sums?|totals?|amounts?|values?)(?: of)?(?= (?:over|under|above|below|higher|lower|greater|more|less|larger|smaller|exceeding|between) )','giu'),()=>' ')
  findNumbers(s,shape.fields.some(f=>f.role==='currency'&&f.values.length>1))
  if(shape.sign&&inCurrency[shape.sign])s.take(inCurrency[shape.sign],()=>' ')
  s.take(new RegExp(L+'(?:(?:regarding|concerning|as for|as to|with regards? to|about)|'+P+'(?:לגבי|(?:בנוגע|בקשר|ביחס) ל?|בעניין)) ?(?=(?:the |all |our |ה |ל )*[\\ue000-\\ue1ff\\ue300-\\ue4ff])','giu'),()=>' ')
  // "all 73 rows" says nothing new.
  s.take(new RegExp('('+N+') ?(?='+M+')','gu'),m=>s.number(m[1]).value.scale===0&&s.number(m[1]).value.units===BigInt(shape.count)&&!s.has(re('top|first|largest|smallest','הכי|ביותר'))?' ':false)

  const parts:Part[]=[],left:string[]=[]
  let doubt:Doubt|undefined,asks=false,wide=false,last=before,first=true,about=!!(s.columns.length||s.rows.length)||tableNouns.test(s.text)
  tableNouns.lastIndex=0
  const pieces=s.text.split(joins).filter(x=>x&&/[\p{L}\p{N}\ue000-\ue4ff]/u.test(x)).map(text=>{
    s.text=' '+text+' ';s.word=''
    const piece=readPart(s,shape),opened=openNames(s,shape,piece.part,loose)
    return {brief:!(s.text.match(/\p{L}+/gu)??[]).some(w=>!light.has(w.toLowerCase())),and:/^[^\p{L}\p{N}\ue000-\ue4ff]*(?:and(?!\p{L})|(?:ו|ו )(?=[\p{L}\ue000-\ue4ff]))/iu.test(text),piece,opened,word:s.word}
  })
  // "For Bezeq, how much is open?": what stands in front holds for the questions after it.
  const head:Condition[]=[];let headRefers=false
  for(const [i,{and,brief,piece,opened,word}] of pieces.entries()){
    const {part}=piece,goes=and&&!parts.length
    if(piece.only&&part.where.length&&!(goes&&last)&&!parts.length&&pieces.slice(i+1).some(({piece:{part:p}})=>p.ops.some(o=>o!=='check')||p.by||p.field)){
      head.push(...part.where);headRefers||=piece.refers;doubt??=opened.doubt??piece.doubt;left.push(...opened.left);about||=piece.refers||part.where.some(c=>c.kind==='flag')
      continue
    }
    if(piece.crown&&last?.by&&!last.top&&!last.spread&&!opened.left.length&&!part.where.length){
      const top={count:part.top!.count,low:part.top!.low}
      if(first&&before)parts.push(last={...last,again:undefined,top})
      else last.top=top
      first=false;asks=true
      continue
    }
    if(piece.crown&&last?.by&&last.top&&!last.top.rows&&!last.spread&&!last.over&&!opened.left.length&&!piece.lost.length&&!part.where.some(c=>c.field.index===last!.by!.index)){
      const said=!!part.top!.low!==!!part.out,low=said!==!!last.out,count=part.top!.count
      if(!(first&&before)&&!part.where.length&&count===last.top.count&&low!==!!last.top.low)last.top.both=true
      else parts.push(last={...last,again:undefined,top:{count,low},where:[...last.where.filter(c=>!part.where.some(x=>x.field.index===c.field.index)),...part.where]})
      first=false;asks=true
      continue
    }
    doubt??=opened.doubt??piece.doubt
    left.push(...opened.left)
    asks||=piece.asks
    about||=piece.refers||part.where.some(c=>c.kind==='flag')
    if(piece.person&&!last?.where.some(c=>c.kind==='is'))left.push(piece.person)
    const where=last?.where??[],fresh=first&&!!before
    first=false
    if(piece.single&&!last?.top?.rows&&!last?.where.length)left.push(piece.single)
    // The rows of a "largest" cannot be counted once more, but their answer says everything about them.
    if(piece.refers&&!piece.detail&&last?.top&&part.ops.some(o=>o!=='check'))left.push(word)
    if((piece.detail||(piece.single||piece.row)&&last?.top?.rows)&&last){
      // The row of the answer says it. In a message of its own the answer comes once more.
      if(fresh)parts.push({...last,again:undefined})
      continue
    }
    if(piece.each&&!part.by){
      // "List the suppliers and how much we paid to each."
      const both=part.where.find(c=>c.kind==='is'&&!c.not&&c.values.length>1)
      const names=both?.field??last?.by??(last?.ops.join()==='values'?last.field:undefined)
      if(!names)left.push(hebrew?'כל אחד':'each')
      else{
        part.by=names
        if(!both){part.every=last!.every;if(!last!.by&&parts.at(-1)===last)parts.pop()}
      }
    }
    if(!part.ops.length&&!part.where.length&&!part.by&&!part.field)continue
    // "How much per supplier, and how many invoices?"
    if(brief&&!fresh&&last?.by&&!last.top&&!last.over&&!part.by&&!part.where.length&&part.ops.length&&part.ops.every(o=>o==='sum'||o==='count')&&!part.ops.some(o=>last!.ops.includes(o))){part.by=last.by;part.every=last.every}
    if(head.length&&!part.ops.includes('check')){
      const own=parts.length?head.filter(c=>!part.where.some(x=>x.field.index===c.field.index)):head,against=own.find(c=>c.kind==='flag'&&part.where.some(x=>x.kind==='flag'&&x.field.index===c.field.index&&x.yes!==c.yes))
      if(against)left.push(against.text||against.field.name)
      part.where=[...own,...part.where]
    }
    if(piece.bare&&last){
      // "And Tom?" is the question before with another name.
      Object.assign(part,{...last,again:undefined,field:part.field??last.field,where:[...where.filter(c=>!part.where.some(x=>x.field.index===c.field.index)),...part.where]})
      asks=true
    }else if(where.length&&(piece.refers||!parts.length&&headRefers||goes&&!part.where.length&&(!!part.by||!part.ops.length)))part.where=[...where.filter(c=>!part.where.some(x=>x.field.index===c.field.index)),...part.where]
    else if(where.length&&!part.where.length&&!piece.wide&&!part.ops.includes('check')&&!(fresh&&piece.named))part.again=where
    else if(where.length&&!piece.wide&&!part.ops.includes('check')){
      // "How much is not paid in March, and how much in April?" is still about what is not paid.
      const others=where.filter(c=>!part.where.some(x=>x.field.index===c.field.index)),same=others.length<where.length
      if(others.length){
        if(brief&&(goes||same&&!fresh))part.where=[...others,...part.where]
        else if(brief||same)part.again=[...others,...part.where]
      }
    }
    if(!part.field&&last?.field?.kind==='number'&&(piece.refers||piece.bare||brief&&!fresh&&part.ops.some(figure)&&!part.ops.some(o=>last!.ops.includes(o))))part.field=last.field
    // "What does Dana still get?" asks for what is open, and "Who paid everything?" for those with nothing open.
    left.push(...piece.lost.filter(w=>!/^(?:still|yet|עוד|עדיין)$/iu.test(w)||!doubt&&!part.where.some(c=>c.kind==='flag'||!!c.field.flag)))
    if(!part.ops.length)part.ops=part.by||part.field?.kind==='number'?['sum']:['list']
    if(part.ops.some(o=>o!=='check'))last=part
    wide||=piece.wide
    parts.push(part)
  }
  if(drawn&&!left.length&&!doubt){
    // "Show that as a chart", "a pie of the expenses": one amount per name.
    const by=party(shape)??shape.fields.find(f=>f.kind==='text'&&!f.own&&!f.flag&&f.role!=='note'&&f.values.length>1&&f.values.length<40)
    if(!parts.length&&before)parts.push({...before,again:undefined})
    else if(!parts.length&&by&&mainAmount(shape))parts.push({ops:['sum'],by,assumed:true,where:[]})
    for(const p of parts)if(!p.by&&by&&p.ops.every(o=>o==='list'||o==='sum')&&mainAmount(shape)){p.ops=['sum'];p.by=by;p.assumed=true}
  }
  const undone=shape.undone,deal=undone&&traded.exec(text)?.[0],counted=dealt.test(text)
  if(deal)for(const p of parts)if(p.ops.some(o=>figure(o)||counted&&(o==='count'||o==='values'))&&![p.by,...p.where.map(c=>c.field)].some(f=>f?.index===undone.field.index))p.where=[...p.where,{kind:'is',field:undone.field,values:undone.values,not:true,text:deal}]
  return {parts:joined(parts),left:[...new Set(left)],doubt,asks:asks||drawn,about,named,wide,chart:drawn||undefined}
}
// "Our business expenses" are not only the "Business cards", and the bank is more than the "Bank fee".
const everyday=/^(?:banks?|business|company|firm|office|shop|store|accounts?|team|staff|partner|cash|money|income|revenue|sales|profit|credit|debit|insurance|בנק|עסק|עסקי|חברה|חברת|משרד|חנות|חשבון|צוות|שותף|מזומן|הכנסה|הכנסות|רווח|אשראי|ביטוח)$/u
/** Words that are still open can be parts of names. What is left then was not understood. */
/** loose: the text speaks of the whole table, so that a part of a name is only a word. */
function openNames(s:Scan,shape:Shape,part:Part,loose:boolean):{left:string[],doubt?:Doubt}{
  const rest=()=>(s.text.replace(/["']/gu,' ').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*|[%\ue000-\ue4ff]/gu)??[]).filter(w=>!small.has(w)&&!hebrewStem(w).slice(1).some(x=>x.length>2&&small.has(x)))
  let doubt:Doubt|undefined
  for(const said of rest()){
    const w=said.replace(loud,'')
    if(!/\p{L}/u.test(w)||w.length<3)continue
    const hits=shape.fields.filter(f=>f.kind==='text'&&!f.flag&&!f.own).flatMap(field=>field.values.filter(v=>{const parts=words(v);return parts.length>1&&hebrewStem(w).some(x=>parts.some(p=>p===x||p.replace(/^ה(?=.{2})/u,'')===x))}).map(value=>({field,value})))
    if(!hits.length||hits.length>8)continue
    s.text=s.text.replace(new RegExp(L+escaped(said)+R,'giu'),' ')
    const [{field,value}]=hits,before=part.where.find(c=>c.kind==='is'&&c.field===field&&!c.not)
    if(hits.length>1||loose||!parties.includes(field.role!)&&hebrewStem(w).some(x=>everyday.test(x))){if(!(before?.kind==='is'&&hits.some(h=>before.values.includes(h.value))))doubt??={why:'name',choices:[...new Set(hits.map(h=>h.value))],word:w}}
    else if(before?.kind==='is'){if(!before.values.includes(value))before.values.push(value)}
    else part.where.push({kind:'is',field,values:[value],text:w})
  }
  const text=(w:string)=>(s.number(w)??s.value(w)??s.column(w)??s.time(w)??s.row(w))?.text??w
  return {left:rest().map(w=>/[\ue000-\ue4ff]/u.test(w)?text(w):unmarked(w)),doubt}
}
/** Parts about the same rows are one answer, and the table is checked once, at the end. */
function joined(parts:Part[]):Part[]{
  const result:Part[]=[],plain=(p:Part)=>!p.ops.some(figure)
  for(const p of parts){
    const ops=p.ops.filter(o=>o!=='check'),before=result.at(-1)
    if(!ops.length)continue
    if(before&&!before.by&&!p.by&&!before.again&&!p.again&&(before.field===p.field||!before.field&&plain(before)||!p.field&&plain(p))&&!before.over&&!p.over&&JSON.stringify(before.where,plainKeys)===JSON.stringify(p.where,plainKeys)&&!(before.top&&p.top)&&!before.cut&&!p.cut){
      before.ops=[...new Set([...before.ops,...ops])];before.field??=p.field;before.top??=p.top
    }else result.push({...p,ops})
  }
  if(parts.some(p=>p.ops.includes('check')))result.push({ops:['check'],where:[]})
  return result
}
/** Two conditions are the same when this gives the same text. Their amounts are whole numbers without a limit, which JSON does not know. */
export const plainKeys=(key:string,v:unknown)=>key==='text'?undefined:typeof v==='bigint'?String(v):v
