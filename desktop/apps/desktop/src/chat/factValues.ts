// Dates, times, amounts and numbers in a text, and how one of them is written in
// place of another. "The rent is 1250, not 1150" has to find "$1,150" and to
// leave "$1,250" behind.

import {familyName} from './firstNames'

export type ValueType='email'|'link'|'phone'|'date'|'time'|'money'|'percent'|'day'|'month'|'number'
export type Value={type:ValueType,start:number,end:number,text:string,key:string,
  month?:number,day?:number,year?:string,minutes?:number,half?:boolean,shared?:boolean,amount?:string,currency?:string,recurring?:boolean,unit?:string}

const months=['january','february','march','april','may','june','july','august','september','october','november','december']
const hebrewMonths=['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר']
const days=['sunday','monday','tuesday','wednesday','thursday','friday','saturday']
const hebrewDays=['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת']
const month='(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)'
const hebrewMonth='(?:ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)'
const monthOf=(word:string)=>{
  const at=months.findIndex(name=>name.startsWith(word.toLowerCase().slice(0,3)))
  return at>=0?at:hebrewMonths.indexOf(word==='מרס'?'מרץ':word)
}
const small=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty']
const tens:Record<string,number>={thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90}
// Feminine and masculine. The word that is replaced shows which one is needed.
const feminine=['אפס','אחת','שתיים','שלוש','ארבע','חמש','שש','שבע','שמונה','תשע','עשר','אחת עשרה','שתים עשרה','שלוש עשרה','ארבע עשרה','חמש עשרה','שש עשרה','שבע עשרה','שמונה עשרה','תשע עשרה','עשרים']
const masculine=['אפס','אחד','שניים','שלושה','ארבעה','חמישה','שישה','שבעה','שמונה','תשעה','עשרה','אחד עשר','שנים עשר','שלושה עשר','ארבעה עשר','חמישה עשר','שישה עשר','שבעה עשר','שמונה עשר','תשעה עשר','עשרים']
const hebrewTens:Record<string,number>={'שלושים':30,'ארבעים':40,'חמישים':50,'שישים':60,'שבעים':70,'שמונים':80,'תשעים':90,'מאה':100}
const others:Record<string,number>={'שתי':2,'שני':2,'שלושת':3,'ארבעת':4,'חמשת':5}
export function numberWord(word:string){
  const key=word.toLowerCase(),at=[small,feminine,masculine].map(list=>list.indexOf(key)).find(n=>n>=0)
  return at??tens[key]??hebrewTens[key]??others[key]
}
const hebrewNumber=[...new Set([...feminine,...masculine])].filter(word=>word!=='אפס').sort((a,b)=>b.length-a.length)
const words='(?:'+[...small.slice(1).reverse(),...Object.keys(tens)].join('|')+')',hebrewWords='(?:'+[...hebrewNumber,...Object.keys(hebrewTens),...Object.keys(others)].join('|')+')'

const amount='\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?'
const sign='[$€£₪]',currencyWord='(?:dollars?|euros?|pounds?|shekels?|nis|usd|eur|gbp|ils)(?![\\p{L}])|ש["״”]ח|שח(?![א-ת])|שקל(?:ים)?(?![א-ת])|דולר(?:ים)?(?![א-ת])|אירו(?![א-ת])|יורו(?![א-ת])'
const start='(?<![\\p{L}\\p{N}]|\\d[.,:/-])'
// "7:30-9:00 pm" and "5-7pm" are two times.
const clockStart='(?<![\\p{L}\\p{N}]|\\d[.,:/])',half='(?<ap>[ap])(?:\\.m\\.?|m)(?![\\p{L}\\p{N}])'
// "5kg" and "2h" are a number with its unit. In "$85k" and "12b" the letter belongs to the number.
const measure='(?:kg|g|mg|km|cm|mm|m|ml|cl|l|h|hrs?|mins?|sqm|lbs?|oz|ft|mph|gb|mb|tb|kwh?|x)(?![\\p{L}\\p{N}])'
const patterns:[ValueType,RegExp][]=[
  ['email',/[a-z\d](?:[a-z\d.%+-]|\\?_)*@[a-z\d-]+(?:\.[a-z\d-]+)+/giu],
  ['link',/(?:https?:\/\/|www\.)[^\s)>\]]*[^\s)>\].,;:!?]/giu],
  // "7.10 pm" is no date.
  ['time',new RegExp(clockStart+'(?<h>1[0-2]|0?[1-9])\\.(?<min>[0-5]\\d) ?'+half,'giu')],
  ['date',new RegExp(start+'(?<m>'+month+')\\.? (?<d>\\d{1,2})(?:st|nd|rd|th)?(?!\\d|[:.,]\\d)(?:,? (?<y>(?:19|20)\\d\\d))?(?!\\d)','giu')],
  ['date',new RegExp(start+'(?<d>\\d{1,2})(?:st|nd|rd|th)?(?: of)? (?<m>'+month+')(?![\\p{L}\\p{N}])(?:,? (?<y>(?:19|20)\\d\\d))?(?!\\d)','giu')],
  ['date',new RegExp('(?<![\\p{N}]|\\d[.,:/-])(?<d>\\d{1,2}) ?(?:[בל]-?)?(?<m>'+hebrewMonth+')(?![א-ת])(?:,? (?<y>(?:19|20)\\d\\d))?(?!\\d)','gu')],
  ['date',new RegExp(start+'(?<d>0?[1-9]|[12]\\d|3[01])(?<s>[./])(?<m>0?[1-9]|1[0-2]|[12]\\d|3[01])\\k<s>(?<y>(?:19|20)?\\d\\d)(?![\\d]|[./]\\d)','gu')],
  ['date',new RegExp(start+'(?<d>0?[1-9]|[12]\\d|3[01])/(?<m>0?[1-9]|[12]\\d|3[01])(?![\\d/]|[.,]\\d)','gu')],
  // "9.3" is a date only where the words say so: ב-9.3, ה-9.3, on 9.3.
  ['date',/(?<=(?:^|[\s(])(?:[ובלהמ]{1,2}-|on ))(?<d>0?[1-9]|[12]\d|3[01])\.(?<m>0?[1-9]|1[0-2])(?!\d|\.\d)/giu],
  ['time',new RegExp(clockStart+'(?<h>[01]?\\d|2[0-4]):(?<min>[0-5]\\d)(?![\\d]|:\\d)(?: ?'+half+')?','giu')],
  ['time',new RegExp(clockStart+'(?<h>1[0-2]|[1-9]) ?'+half,'giu')],
  ['time',/(?<![\p{L}])(?:noon|midnight)(?![\p{L}])/giu],
  ['money',new RegExp('(?<![\\p{L}\\p{N}.,])(?<c>'+sign+') ?(?<n>'+amount+')(?![\\d\\p{L}]|[.,]\\d)','gu')],
  ['money',new RegExp(start+'(?<n>'+amount+') ?(?<c>'+sign+'|'+currencyWord+')','giu')],
  ['percent',new RegExp(start+'(?<n>\\d+(?:\\.\\d+)?) ?(?:%|percent(?![\\p{L}])|per cent(?![\\p{L}])|אחוז(?:ים)?(?![א-ת]))','giu')],
  ['percent',new RegExp('(?<![\\p{L}\\p{N}])[בל]?(?<w>'+words+'|'+hebrewWords+') (?:percent(?![\\p{L}])|per cent(?![\\p{L}])|אחוז(?:ים)?(?![א-ת]))','giu')],
  ['phone',/(?<![\p{L}\p{N}.,:/@-])(?:\+?1[ .-])?\d{3}\.\d{3}\.\d{4}(?![\p{L}\p{N}@]|[-:/.,]\d)/gu],
  ['phone',/(?<![\p{L}\p{N}.,:/@]|(?<![א-ת])-)(?:\+\d{1,3}[ -]?)?\(?\d{2,4}\)?(?:[ -]?\d{2,5}){1,4}(?![\p{L}\p{N}@]|[-:/]\d|,\d|\.\d)/gu],
  ['day',new RegExp('(?<![\\p{L}\\p{N}])(?<w>'+days.join('|')+')(?<s>s)?(?![\\p{L}])','giu')],
  ['day',new RegExp('(?<=(?<![א-ת])[ולבמהשכ]{0,3}(?:יום|ימי) )(?<w>'+hebrewDays.join('|')+'|[א-ו][\'׳’])(?![א-ת])','gu')],
  ['day',/(?<=(?<![א-ת])[ובלמהש]{0,2})(?<w>שבת)(?![א-ת])/gu],
  ['month',new RegExp('(?<![\\p{L}\\p{N}])(?<m>January|February|March|April|June|July|August|September|October|November|December|(?<=(?:[Ii]n|of|[Uu]ntil|[Tt]ill|[Bb]y|[Ss]ince|[Bb]efore|[Aa]fter|[Ff]rom|to) )May|May(?= (?:19|20)\\d\\d))(?![\\p{L}])(?:,? (?<y>(?:19|20)\\d\\d)(?!\\d))?','gu')],
  ['month',new RegExp('(?<=(?<![א-ת])(?:[בלמ]|חודש ))(?<m>'+hebrewMonth+')(?![א-ת])(?:,? (?<y>(?:19|20)\\d\\d)(?!\\d))?|(?<=(?<![א-ת]))(?<n>'+hebrewMonth+'),? (?<z>(?:19|20)\\d\\d)(?!\\d)','gu')],
  // The 1 of "1,200" and the 12 of "12,50 €" are a part of another number.
  ['number',new RegExp('(?<![$€£₪] ?)'+start+'(?<n>'+amount+')(?![\\p{N}%]|[-:/.]\\d|,\\d{3}(?!\\d)|,\\d\\d(?![\\d,])|(?!'+measure+')\\p{L})','giu')],
  ['number',new RegExp('(?<![\\p{L}\\p{N}-])(?<w>'+words+')(?![\\p{L}\\p{N}-])','giu')],
  ['number',new RegExp('(?<=(?<![\\p{L}\\p{N}])[ובלמה]{0,2}-?)(?<![\\p{N}])(?<w>'+hebrewWords+')(?![\\p{L}\\p{N}])','gu')],
]
const digits=(text:string)=>text.replace(/\D/gu,'')
/** A phone number without its country code, so that +972 50… and 050… are the same. */
const national=(text:string)=>digits(text).replace(/^00/u,'').replace(/^972(?=\d{8,9}$)/u,'').replace(/^0/u,'')
function describe(type:ValueType,match:RegExpMatchArray,before:string,after:string):Partial<Value>|undefined{
  const g=match.groups??{},text=match[0]
  if(type==='email')return {key:text.replace(/\\/gu,'').toLowerCase()}
  if(type==='link')return {key:text.toLowerCase().replace(/^https?:\/\/|\/$/gu,'')}
  if(type==='date'){
    const named=monthOf(g.m)
    if(named<0)return {key:'n'+Number(g.d)+'/'+Number(g.m),day:Number(g.d),month:Number(g.m),year:g.y}
    if(Number(g.d)<1||Number(g.d)>31)return
    return {key:named+'/'+Number(g.d),day:Number(g.d),month:named,year:g.y}
  }
  if(type==='time'){
    if(!g.h)return {key:/noon/iu.test(text)?'720':'0',minutes:/noon/iu.test(text)?720:0,half:true}
    const hour=Number(g.h),half=!!g.ap,minutes=(half?hour%12+(g.ap.toLowerCase()==='p'?12:0):hour)*60+Number(g.min??0)
    // "7:30-9:00 pm" and "from 7:30 to 9 pm": both are in the evening.
    const range=half||hour>12||!hour?undefined:after.match(/^ ?(?:[-–—]|to|till|until|and) ?(1[0-2]|0?[1-9])(?::([0-5]\d))? ?([ap])\.?m(?!\p{L})/iu)
    if(range){
      const late=range[3].toLowerCase()==='p'?720:0,to=Number(range[1])%12*60+Number(range[2]??0)+late,own=hour%12*60+Number(g.min??0),from=own+late<to?own+late:own+720-late
      return {key:String(from),minutes:from,half:true,shared:true}
    }
    return hour>24||half&&hour>12?undefined:{key:String(minutes),minutes,half}
  }
  if(type==='percent'&&g.w)return {key:String(numberWord(g.w)),amount:String(numberWord(g.w))}
  if(type==='money'||type==='percent')return {key:String(Number(g.n.replace(/,/gu,''))),amount:g.n,currency:g.c}
  if(type==='phone'){
    const n=digits(text)
    // "2022-2025" are years, and an identity number of nine digits is no phone number.
    if(n.length<7||n.length>15||/^(?:19|20)\d\d[ -](?:19|20)\d\d$/u.test(text)||(text.match(/\(/gu)?.length??0)!==(text.match(/\)/gu)?.length??0))return
    if(/^\d+$/u.test(text)&&!/^0\d{8,9}$/u.test(text)&&!(n.length===10&&/^[2-9]/u.test(n))&&!/(?:phone|tel|cell|mobile|call|text|whatsapp|number|טלפון|נייד|להתקשר|מספר)[^\n]{0,30}$/iu.test(before))return
    return {key:national(text)}
  }
  if(type==='day'){
    const at=g.w.length===2&&/[א-ו]/u.test(g.w)?'אבגדהו'.indexOf(g.w[0]):Math.max(days.indexOf(g.w.toLowerCase()),hebrewDays.indexOf(g.w))
    return {key:String(at),recurring:!!g.s||/(?:every|each|ימי) $|כל יום $/iu.test(before)}
  }
  if(type==='month')return {key:String(monthOf(g.m??g.n)),month:monthOf(g.m??g.n),year:g.y??g.z}
  // "The right one" is no number.
  if(g.w?.toLowerCase()==='one'&&/(?<!\p{L})(?:the|this|that|another|right|correct|new|old|other|first|last|only|which|no|any|every|each|some)\s$/iu.test(before))return
  const n=g.w!==undefined?numberWord(g.w):Number(g.n.replace(/,/gu,''))
  return n===undefined?undefined:{key:String(n),amount:g.n}
}

/** Every value of the text, without overlaps. The more exact kinds come first. */
export function valuesIn(text:string):Value[]{
  const found:Value[]=[]
  for(const [type,pattern] of patterns)for(const match of text.matchAll(pattern)){
    const from=match.index,to=from+match[0].length
    if(found.some(value=>from<value.end&&to>value.start))continue
    const more=describe(type,match,text.slice(Math.max(0,from-40),from),text.slice(to,to+30))
    if(!more)continue
    const unit=type==='number'?text.slice(to).match(/^[ -]?(\p{L}[\p{L}'"׳״-]*)/u)?.[1]:undefined
    // "שני שגב" is Shani Segev and not two of something.
    if(unit&&match[0]==='שני'&&(familyName(unit)||/^(?:בן|בר|אבו)$/u.test(unit)))continue
    found.push({type,start:from,end:to,text:match[0],...more,unit} as Value)
  }
  return found.sort((a,b)=>a.start-b.start)
}

/** The one value that this text consists of. */
export function onlyValue(text:string):Value|undefined{
  const all=valuesIn(text)
  return all.length===1&&all[0].start===0&&all[0].end===text.length?all[0]:undefined
}
/** "Tuesday, not Monday" leaves out the word for "day" in Hebrew: "שלישי ולא שני", "בשלישי". */
export function hebrewDay(word:string){
  const text=hebrewDays.includes(word)?word:word.replace(/^[בלמהו]/u,''),at=hebrewDays.indexOf(text)
  return at<0?undefined:{text,key:String(at)}
}

const unitOf=(unit:string|undefined)=>unit?.toLowerCase().replace(/(?<=[a-z]{2})s$/u,'').replace(/^ה(?=[א-ת]{4})/u,'')
export function sameValue(a:Value,b:Value){
  if(a.type!==b.type)return a.type==='number'&&b.type==='money'&&a.key===b.key
  if(a.type==='number'&&a.unit&&b.unit&&unitOf(a.unit)!==unitOf(b.unit))return false
  if((a.type==='date'||a.type==='month')&&a.year&&b.year&&a.year.slice(-2)!==b.year.slice(-2))return false
  // "The 5th, not the 3rd"
  if(a.type==='date'&&a.month===undefined)return a.day===b.day
  // "3:00" can mean 3:00 PM. "15:00" cannot.
  if(a.type==='time'&&a.key!==b.key)return a.half!==b.half&&a.minutes!%720===b.minutes!%720&&(a.half?b:a).minutes!<780
  return a.key===b.key
}

const caseOf=(like:string,text:string)=>like===like.toUpperCase()&&like!==like.toLowerCase()&&like.length>1?text.toUpperCase():
  /^\p{Lu}/u.test(like)?text.replace(/^\p{L}/u,first=>first.toUpperCase()):text
const grouped=(n:string)=>n.replace(/^\d+/u,whole=>whole.replace(/\B(?=(?:\d{3})+$)/gu,','))
/** "The 5th" and "ה-5" are a day of the month that is named in the document. */
export function dayOnly(text:string):Value|undefined{
  const m=text.match(/(?<![\p{L}\d])\d{1,2}(?=(?:st|nd|rd|th)(?!\p{L}))|(?<=(?<![א-ת])[ובלמש]?ה-?)\d{1,2}(?!\d|[:.,/]\d)/iu)
  if(!m||Number(m[0])<1||Number(m[0])>31)return
  const ending=text.slice(m.index!+m[0].length).match(/^(?:st|nd|rd|th)/iu)?.[0]??''
  return {type:'date',start:m.index!,end:m.index!+m[0].length+ending.length,text:m[0]+ending,key:'?/'+Number(m[0]),day:Number(m[0])}
}
/** `now` in the form in which `like` stands in the document. */
export function writtenLike(now:Value,like:Value):string{
  if(now.type!==like.type&&!(now.type==='number'&&like.type==='money'))return now.text
  if(like.type==='phone'){
    const plain=digits(now.text),shape=digits(like.text)
    // Only a number without separators is written like the old one.
    if(plain!==now.text)return now.text
    if(plain.length===shape.length&&/^0/u.test(plain)===/^0/u.test(shape)){
      let at=0
      return like.text.replace(/\d/gu,()=>plain[at++])
    }
    const code=like.text.match(/^\+972([ -]?)/u)
    return code&&/^0\d{8,9}$/u.test(plain)&&national(like.text).length===plain.length-1?
      like.text.slice(0,code[0].length)+(()=>{let at=1;return like.text.slice(code[0].length).replace(/\d/gu,()=>plain[at++]??'')})():now.text
  }
  if(like.type==='money'){
    const n=(now.amount??now.key).replace(/,/gu,''),group=/,\d{3}/u.test(like.amount!)||!/\d{4}/u.test(like.amount!)&&(n.split('.')[0].length>3)
    // Another currency is meant, so the whole amount is taken as it was written.
    if(now.type==='money'&&currencyOf(now.currency)!==currencyOf(like.currency))return now.text
    return like.text.replace(like.amount!,()=>group?grouped(n):n)
  }
  if(like.type==='percent')return !/\d/u.test(like.text)?now.text:like.text.replace(/\d+(?:\.\d+)?/u,()=>now.amount!)
  if(like.type==='time'){
    const {minutes,half}=now
    if(/noon|midnight/iu.test(now.text+like.text))return now.text
    let value=minutes!
    // "8:15" next to "7 pm" is in the evening too. "12:00" next to "9 am" is noon, and whoever writes "08:15" means the morning.
    if(!half&&like.half&&value<720&&value>=60&&like.minutes!>=720&&!/^0/u.test(now.text))value+=720
    if(like.half){
      const hour=Math.floor(value/60)%24,shown=hour%12||12,rest=String(value%60).padStart(2,'0')
      const [,space,mark]=like.text.match(/^\d{1,2}(?:[:.]\d\d)?( ?)([ap]\.?m\.?)$/iu)??['',' ','PM']
      const letter=hour>=12?'p':'a',written=mark.replace(/^[ap]/iu,first=>first===first.toUpperCase()?letter.toUpperCase():letter)
      const point=/\d\.\d/u.test(like.text)||!/\d:\d/u.test(like.text)&&/\d\.\d/u.test(now.text)?'.':':'
      // "8:00" for "7:30" in "7:30-9:00 pm"
      if(like.shared&&(hour>=12)===(like.minutes!>=720))return shown+point+rest
      return shown+(/\d[:.]\d/u.test(like.text)||rest!=='00'?point+rest:'')+space+written
    }
    // A clock of 24 hours, and "3:00" for the afternoon stays "3:00".
    const hour=half&&like.minutes!<720&&!/^0/u.test(like.text)&&value>=780&&like.minutes!%720===like.minutes!&&like.minutes!<420?Math.floor(value/60)-12:Math.floor(value/60)
    return String(hour).padStart(/^0\d/u.test(like.text)?2:1,'0')+':'+String(value%60).padStart(2,'0')
  }
  if(like.type==='date'){
    if(like.key.startsWith('n')!==now.key.startsWith('n'))return now.text
    if(like.key.startsWith('n')){
      const pad=(n:number,old:string)=>String(n).padStart(/^0/u.test(old)?2:1,'0'),[d,m]=like.text.split(/[./]/u)
      return like.text.replace(/^\d+([./])\d+/u,(_,mark:string)=>pad(now.day!,d)+mark+pad(now.month!,m)).replace(/\d+$/u,last=>like.year&&now.year?now.year.slice(-last.length):last)
    }
    // "June" and "July" are whole names with four letters, "May" can be both.
    const hebrew=/[א-ת]/u.test(like.text),short=/(?<!\p{L})(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)(?!\p{L})/iu.test(like.text)
    const name=hebrew?hebrewMonths[now.month!]:short?months[now.month!].slice(0,3):months[now.month!],ending=(n:number)=>n%10===1&&n!==11?'st':n%10===2&&n!==12?'nd':n%10===3&&n!==13?'rd':'th'
    return like.text.replace(hebrew?new RegExp(hebrewMonth,'u'):new RegExp(month+'\\.?','iu'),old=>monthOf(old)===now.month?old:caseOf(old,name)+(old.endsWith('.')&&name!=='may'?'.':''))
      .replace(/(?<!\d)\d{1,2}(st|nd|rd|th)?(?!\d)/iu,(_,ordinal?:string)=>now.day!+(ordinal?ending(now.day!):''))
      .replace(/(?:19|20)\d\d$/u,year=>now.year??year)
  }
  if(like.type==='day')return /[א-ת]/u.test(like.text)?/['׳’]/u.test(like.text)?Number(now.key)===6?'שבת':'אבגדהו'[Number(now.key)]+like.text[1]:hebrewDays[Number(now.key)]:
    caseOf(like.text,days[Number(now.key)])+(/s$/iu.test(like.text)?'s':'')
  if(like.type==='month')return (/[א-ת]/u.test(like.text)?hebrewMonths[Number(now.key)]:caseOf(like.text,months[Number(now.key)]))+
    (like.year?like.text.slice(like.text.search(/,? \d{4}$/u)).replace(/\d{4}$/u,year=>now.year??year):'')
  if(like.type==='number'){
    const n=Number(now.key)
    if(/\d/u.test(like.text))return Number.isInteger(n)&&/,/u.test(like.text)?grouped(now.key):now.amount??now.key
    if(/[a-z]/iu.test(like.text))return n<=20&&Number.isInteger(n)?caseOf(like.text,small[n]):now.text
    const list=feminine.includes(like.text)&&!masculine.includes(like.text)||like.text==='שתי'?feminine:masculine.includes(like.text)?masculine:undefined
    return list&&n<=20&&Number.isInteger(n)&&n>2?list[n]:now.text
  }
  return now.text
}
function currencyOf(mark:string|undefined){
  const m=(mark??'').toLowerCase()
  return !m?'':/^(?:\$|dollar|usd|דולר)/u.test(m)?'$':/^(?:€|eur|אירו|יורו)/u.test(m)?'€':/^(?:£|pound|gbp)/u.test(m)?'£':'₪'
}

const street='(?:street|st\\.?|road|rd\\.?|avenue|ave\\.?|lane|ln\\.?|drive|way|place|court|square|boulevard|blvd\\.?|close|crescent|terrace|row)'
/** "12 Oak Street", "האלון 25" behind "רחוב" */
export const addressPattern=new RegExp('(?<![\\p{L}\\p{N}])\\d+[a-z]?,? (?:[\\p{L}][\\p{L}\'.-]* ){1,3}'+street+'(?!\\p{L})|(?<=(?<!\\p{L})(?:[בלמהו]{0,2}(?:רחוב|רח\')|כתובת:?|ועד הבית,) )[א-ת][א-ת"\'-]*(?: [א-ת"\'-]+){0,2} \\d+(?!\\d)|(?<!\\p{L})(?:[בלמ]?(?:דרך|שדרות|שד\'|סמטת|כיכר)) [א-ת"\'-]+(?: [א-ת"\'-]+){0,2} \\d+(?!\\d)','giu')
export const roads='(?:street|road|avenue|lane|boulevard|square|terrace|crescent)'
const hebrewRoad="[א-ת][א-ת\"'-]+(?:(?<=(?<![א-ת])(?:בן|בר|אבן|דוד|שלום|הרב|רבי|בית|יהודה|שאול|ארבע|יוני|קרן|כצנלסון|נחלת|תל|באר|עמק|הר|כפר|גן|שלמה|המלך|הנביא|נחל|שער)) [א-ת][א-ת\"'-]+)?"
/** "Maple Street" and "הזית" behind "רחוב", with or without a number. */
export const streetPattern=new RegExp("(?<![\\p{L}\\p{N}])(?:(?!(?:The|On|At|In|From|To|Our|My|Your|This|That|Near|Off|Along|Around|Behind|Across|And|Dear)\\s)\\p{Lu}[\\p{L}'-]*\\.? ){1,3}"+roads.replace(/(?<=[(|:])\p{L}/gu,letter=>'['+letter+letter.toUpperCase()+']')+"(?!\\p{L})|(?<=(?<!\\p{L})[ובלמהשכ]{0,3}(?:רחוב|רח'|שדרות|שד'|סמטת) )"+hebrewRoad,'gu')
/** The street in "change it to cedar street" and "תשני לרחוב הזית". */
export const streetNamed=new RegExp("(?<![\\p{L}\\p{N}])(?:\\p{L}[\\p{L}'-]* ){1,3}"+roads+"(?!\\p{L})|(?<=(?<!\\p{L})[בלמה]{0,2})(?:רחוב|רח'|שדרות|שד'|סמטת) [א-ת][א-ת\"'-]+(?: [א-ת][א-ת\"'-]+){0,2}",'iu')
