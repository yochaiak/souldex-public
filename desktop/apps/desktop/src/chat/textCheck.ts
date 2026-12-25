import type {Locale,Message} from './kinds'
import {informs,worldClaims} from './ownText.ts'

// A letter in the user's name must not promise two years of warranty when
// nobody spoke of them. This finds the details of a finished text that do not
// appear in anything the user wrote. They are named in one line below the text.
// The text itself stays as it is, so that it can be copied and sent.


const clean=(text:string)=>text.normalize('NFKC').replace(/[\u0591-\u05bd\u05bf-\u05c7\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'').replace(/[’׳‘`]/gu,"'").replace(/[״“”]/gu,'"').replace(/[־‐‑–—−]/gu,'-').replace(/\*\*|__|\\(?=[^\p{L}\p{N}\s])/gu,'')

// Numbers as people write them. Hebrew has a form for men, for women and one
// before a noun, English has "twenty-five".
const small:Record<string,number>={}
const add=(value:number,words:string)=>{for(const word of words.split(' '))small[word]=value}
add(1,'one אחד אחת');add(2,'two שני שתי שניים שתיים');add(3,'three שלוש שלושה שלושת');add(4,'four ארבע ארבעה ארבעת');add(5,'five חמש חמישה חמשת')
add(6,'six שש שישה ששת');add(7,'seven שבע שבעה שבעת');add(8,'eight שמונה שמונת');add(9,'nine תשע תשעה תשעת');add(10,'ten עשר עשרה עשרת')
add(11,'eleven');add(12,'twelve dozen');add(13,'thirteen');add(14,'fourteen');add(15,'fifteen');add(16,'sixteen');add(17,'seventeen');add(18,'eighteen');add(19,'nineteen')
add(20,'twenty עשרים');add(30,'thirty שלושים');add(40,'forty ארבעים');add(50,'fifty חמישים');add(60,'sixty שישים');add(70,'seventy שבעים');add(80,'eighty שמונים');add(90,'ninety תשעים')
add(100,'hundred מאה');add(200,'מאתיים');add(1000,'thousand אלף');add(2000,'אלפיים')
const teens:Record<string,number>={'אחד':11,'אחת':11,'שנים':12,'שניים':12,'שתים':12,'שתיים':12,'שלוש':13,'שלושה':13,'ארבע':14,'ארבעה':14,'חמש':15,'חמישה':15,'שש':16,'שישה':16,'שבע':17,'שבעה':17,'שמונה':18,'תשע':19,'תשעה':19}
const words=Object.keys(small).sort((a,b)=>b.length-a.length).join('|')
const spelledNumber='(?:(?:'+Object.keys(teens).join('|')+') עשרה?|(?:'+words+')(?:[ -]ו?(?:'+words+'))?)'
function valueOf(word:string){
  const teen=/^([א-ת]+) עשרה?$/u.exec(word)
  if(teen&&teens[teen[1]])return teens[teen[1]]
  const [first,second]=word.toLowerCase().split(/[ -]/u)
  const a=small[first],b=second?small[second]??small[second.replace(/^ו/u,'')]:undefined
  return b===undefined?a:a<b&&(b===100||b===1000)?a*b:a+b
}
const digits=(s:string)=>Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(s)?s.replace(/,/gu,''):s.replace(',','.'))

const weekdays:[RegExp,number][]=[
  [/sundays?|ראשון|א'/iu,0],[/mondays?|שני|ב'/iu,1],[/tuesdays?|שלישי|ג'/iu,2],[/wednesdays?|רביעי|ד'/iu,3],
  [/thursdays?|חמישי|ה'/iu,4],[/fridays?|שישי|ו'/iu,5],[/saturdays?|שבת/iu,6]]
const weekday=/(?<!\p{L})(?:sun|mon|tues|wednes|thurs|fri|satur)days?(?!\p{L})|(?<![א-ת])[ושבלמהכ]{0,3}(?:יום|ימי) (?:ראשון|שני|שלישי|רביעי|חמישי|שישי|ה?שבת|[א-ו]')(?![א-ת])(?!-ה)|(?<![א-ת])[ושבלמה]{0,2}שבת(?![א-ת])(?= ?(?:הקרובה|הבאה|הזאת|הזו|,? ?ב-?\d|,? ?ה?-?\d))/giu
// "מהיום הראשון" is the first day, but a person can also mean Sunday.
const sundayToo=(text:string)=>text.replace(/(?<![א-ת])([ושבלמהכ]{0,3}(?:יום|ימי) )ה(?=(?:ראשון|שני|שלישי|רביעי|חמישי|שישי)(?![א-ת]))/gu,'$1')
const dayOf=(s:string)=>weekdays.find(([name])=>name.test(s.replace(/^[ושבלמהכ]{0,3}(?:יום|ימי) ה?/u,'')))?.[1]

const monthNames='january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר'
const monthOf=(s:string)=>{
  const name=s.toLowerCase().replace(/^ב/u,'')
  const hebrew=['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'].indexOf(name==='מרס'?'מרץ':name)
  return hebrew>=0?hebrew+1:['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(name.slice(0,3))+1
}
const dates=[
  new RegExp('(?<![\\p{L}\\d])(?:ה|ב|ל|מ|עד |ב-|ה-|ל-|מ-)?(?<day>\\d{1,2})(?:st|nd|rd|th)?(?: of)?(?: ל| ב|[ -])(?<month>'+monthNames+')(?![\\p{L}])(?:,? (?<year>20\\d\\d|19\\d\\d))?','giu'),
  new RegExp('(?<![\\p{L}\\d])(?<month>'+monthNames+') (?<day>\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,? (?<year>20\\d\\d|19\\d\\d))?','giu'),
  /(?<![\d.\/])(?<day>\d{1,2})[./-](?<month>\d{1,2})[./-](?<year>(?:20|19)?\d\d)(?![\d])/gu,
  /(?<![\d.\/])(?<day>\d{1,2})[./](?<month>\d{1,2})(?![\d/%]|\.\d)/gu]
// "In March", "באפריל". The Hebrew במאי is also a film director.
const bareMonth=new RegExp('(?<!\\p{L})(?:in|since|until|by|from|last|this|next|early|late|mid|during)[ -](?<month>'+monthNames+')(?!\\p{L}|\\.?\\d| \\d)|(?<![א-ת])(?:(?:חודש|מאז|עד|סוף|תחילת|אמצע) (?<month2>'+monthNames+')|[ושכ]{0,2}[בלמ](?<month3>(?!מאי)(?:'+monthNames+')))(?![א-ת])','giu')
const phone=/(?<![\d\p{L}])(?:\+?\d{1,3}[ -]?)?(?:\(\d{1,4}\)[ -]?)?\d{2,4}[ -]?\d{3,4}(?:[ -]?\d{2,4}){0,2}(?![\d\p{L}])/gu
const time=/(?<![\d:.])(?<hour>[01]?\d|2[0-4])[:.](?<minute>[0-5]\d)(?![\d:])(?: ?(?<half>[ap]\.?m\.?))?|(?<![\d:.])(?<hour2>1?\d) ?(?<half2>[ap]\.?m\.?)(?!\p{L})/giu
const address=/https?:\/\/[^\s)>\]]+|(?<![\p{L}\d@.])[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\p{L}\d@.])www\.[^\s)>\]]+/giu
const placeholder=/\[[^\]\n]{2,40}\](?!\()|<(?:phone|name|date|address|email|שם|טלפון|תאריך)[^>\n]{0,20}>|\{[^}\n]{2,30}\}|(?<![_\p{L}])_{3,}(?!_*\p{L})|\bX{3,}\b|(?<![\p{L}\d])(?:\(שם[^)\n]{0,24}\)|\((?:your|name|date)[^)\n]{0,24}\))/giu

const unit:[RegExp,number][]=[
  [/^(?:seconds?|secs?|שניות)$/iu,1/86400],[/^(?:minutes?|mins?|דקות|דקה|דק')$/iu,1/1440],[/^(?:hours?|hrs?|שעות|שעה)$/iu,1/24],[/^(?:days?|nights?|ימים|יום|ימי|לילות)$/iu,1],
  [/^(?:weeks?|שבועות|שבוע)$/iu,7],[/^(?:months?|חודשים|חודש|חודשי)$/iu,30],[/^(?:years?|שנים|שנה|שנות)$/iu,365]]
const periodUnits='seconds?|minutes?|mins?|hours?|hrs?|(?:business |working |calendar )?days?|nights?|weeks?|months?|years?|שניות|דקות|דקה|שעות|שעה|ימים|יום|ימי|שבועות|שבוע|חודשים|חודש|חודשי|שנים|שנה|שנות'
const dual:Record<string,number>={'שעתיים':2/24,'יומיים':2,'שבועיים':14,'חודשיים':60,'שנתיים':730}
const daysOf=(count:number,name:string)=>count*(unit.find(([u])=>u.test(name.replace(/^(?:business|working|calendar) /iu,'')))?.[1]??Number.NaN)
// "תשלומים חודשיים" are monthly payments, not two months.
const dualPeriod=/(?<!(?:ים|(?<!אחרי)ות) )(?<![א-ת])(?:[ושבלמכ]{0,3}?)(?<dual>שעתיים|יומיים|שבועיים|חודשיים|שנתיים)(?![א-ת])/gu
const countedPeriod=new RegExp('(?<![\\p{L}\\d.,])(?:[ושבלמהכ]{0,3}-?)(?<count>\\d{1,4}(?:[.,]\\d+)?|'+spelledNumber+')[ -](?<unit>'+periodUnits+')(?!\\p{L})','giu')
// "An hour and 20 minutes", "שעתיים ועשר דקות".
const hourAndMinutes=new RegExp('(?<![\\p{L}\\d])[ושבלמהכ]{0,3}-?(?:(?<hours>\\d{1,3}|'+spelledNumber+') (?:hours?|hrs?|שעות)|(?:an|one) hour|(?<two>שעתיים)|שעה)(?:,? and |,? ו-?|,? )(?<minutes>\\d{1,2}|'+spelledNumber+') (?:minutes?|mins?|דקות)(?!\\p{L})','giu')
const number=(s:string)=>/\d/u.test(s)?digits(s):valueOf(s)
const inAll=(m:RegExpMatchArray)=>{const g=m.groups!;return (g.hours?number(g.hours):g.two?2:1)/24+number(g.minutes)/1440}
const range=new RegExp('(?<![\\p{L}\\d.,/:-])(?:[ושבלמהכ]{1,3}-?)?(?<from>\\d{1,4}(?:\\.\\d+)?) ?- ?(?<to>\\d{1,4}(?:\\.\\d+)?) ?(?:'+periodUnits+'|%|[$€£₪]|percent|dollars?|euros?|pounds?|shekels?|ש"ח|שקלים|שקל|אחוזים|אחוז|kg|km|cm|mm|met(?:er|re)s?|miles?|people|guests|מטר|מ"ר|ס"מ|ק"מ|ק"ג|קילו|גרם|אנשים|אורחים)(?!\\p{L})','giu')
// "An hour and a half", "שלוש שנים וחצי".
const halfPeriod=new RegExp('(?<![\\p{L}\\d])(?:[ושבלמהכ]{0,3}-?)(?:(?<count>an?|\\d{1,3}|'+spelledNumber+') )?(?:(?<unit>'+periodUnits+')|(?<dual>שעתיים|יומיים|שבועיים|חודשיים|שנתיים))(?: and a half| וחצי)(?!\\p{L})','giu')
const halfDays=(m:RegExpMatchArray)=>{
  const g=m.groups!,count=!g.count||/^an?$/iu.test(g.count)?1:/\d/u.test(g.count)?digits(g.count):valueOf(g.count)
  const one=daysOf(1,g.unit??({'שעתיים':'שעה','יומיים':'יום','שבועיים':'שבוע','חודשיים':'חודש','שנתיים':'שנה'} as Record<string,string>)[g.dual])
  return one*((g.dual?2:count)+.5)
}
const barePeriod=new RegExp('(?:(?<![\\p{L}])(?:within|for|in|after|every) (?:an?|the next|one) (?<unit>minute|hour|day|week|month|year)(?!\\p{L}))|(?<![א-ת])(?:(?:ב?תוך|למשך|בעוד|כעבור|לתקופה של) |(?<=(?:אחריות|בתוקף|חוזה|מנוי|התחייבות|שכירות) )ל)(?<unit2>דקה|שעה|יום|שבוע|חודש|שנה)(?![א-ת])','giu')
const amount=/(?:[$€£₪] ?(?<before>\d+(?:,\d{3})*(?:\.\d+)?)(?<scale2>k(?!\p{L})|(?= (?:thousand|million)) \p{L}+)?)|(?<![\p{L}\d.,/:])(?:[ושבלמהכ]{0,3}-?)(?<number>\d+(?:,\d{3})*(?:\.\d+)?)(?<scale>k(?!\p{L})|(?= (?:thousand|million|אלף|מיליון)) \p{L}+)? ?(?<unit>%|‰|[$€£₪]|percent|dollars?|euros?|pounds?|shekels?|nis|ils|usd|eur|gbp|ש"ח|שקלים|שקל|אחוזים|אחוז|דולרים|דולר|יורו|אירו|kg|km|cm|mm|m²|sqm|kilos?|grams?|lit(?:er|re)s?|met(?:er|re)s?|miles?|people|guests|persons|units|מטר|מ"ר|ס"מ|ק"מ|ק"ג|קילו|גרם|ליטר|אנשים|אורחים|איש|יחידות)?(?![\d\p{L}\[])/giu

const relative:[RegExp,number][]=[[/(?<!\p{L})(?:today|tonight|this (?:morning|afternoon|evening))(?!\p{L})|(?<![א-ת])[ושמל]{0,2}(?:היום|הערב|הבוקר)(?![א-ת])/iu,0],
  [/(?<!\p{L})tomorrow(?!\p{L})|(?<![א-ת])[ושמל]{0,2}מחר(?![א-ת])/iu,1],[/(?<!\p{L})yesterday(?!\p{L})|(?<![א-ת])[ושמל]{0,2}אתמול(?![א-ת])/iu,-1],[/(?<![א-ת])מחרתיים(?![א-ת])/iu,2]]
const key=(day:number,month:number)=>day+'/'+month
const valid=(day:number,month:number)=>day>=1&&day<=31&&month>=1&&month<=12
/** A date without a year means the nearest one. */
function nearest(day:number,month:number,now:Date){
  return [-1,0,1].map(n=>new Date(now.getFullYear()+n,month-1,day)).sort((a,b)=>Math.abs(+a-+now)-Math.abs(+b-+now))[0]
}

// A year has twelve months, although 12 × 30 days are a little less.
const sameTime=(a:number,b:number)=>Math.abs(a-b)<=.02*Math.max(a,b)
// 8392017 is not the given 83920174. Only gaps, a country code and a first 0 mean nothing.
const holds=(given:string,number:string)=>new RegExp('(?:^| )(?:00)?(?:972|44|1)? ?0? ?'+[...number.replace(/^(?:972|1|44)(?=\d{8})/u,'').replace(/^0/u,'')].join(' ?')+'(?: |$)','u').test(given)
type Said={text:string,loose:Set<number>,compact:string,months:Set<number>,inMonths:Set<number>,numbers:Set<number>,periods:Set<number>,times:Set<number>,dates:Set<string>,days:Set<number>,dated:Set<number>,years:Set<number>}
// The same hour is written as 7, 19:00, 7 pm or שבע.
const clock=(hour:number,minute:number)=>hour%12*60+minute
function known(said:string,now:Date):Said{
  const text=clean(said),numbers=new Set<number>(),periods=new Set<number>(),times=new Set<number>(),months=new Set<number>(),found=new Set<string>(),days=new Set<number>(),dated=new Set<number>(),years=new Set<number>()
  for(const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/gu))numbers.add(digits(m[0].replace(/,$/u,'')))
  for(const m of text.matchAll(new RegExp('(?<![\\p{L}])[ושבלמהכ]{0,2}?('+spelledNumber+')(?!\\p{L})','giu')))numbers.add(valueOf(m[1]))
  // "An hour and 20 minutes" are 80 minutes, and neither an hour nor 20 minutes.
  for(const m of text.matchAll(hourAndMinutes))periods.add(inAll(m))
  const whole=text.replace(hourAndMinutes,' ')
  for(const m of whole.matchAll(countedPeriod))periods.add(daysOf(number(m.groups!.count),m.groups!.unit))
  // "20 minutes" are not 20 seconds. The number alone counts only when it was given without a unit of time.
  const loose=new Set<number>()
  // "From 5 pm" gives no "five years" either.
  for(const m of dates.reduce((rest,pattern)=>rest.replace(pattern,' '),whole.replace(countedPeriod,' ').replace(time,' ')).matchAll(new RegExp('(?<![\\p{L}\\d])[ושבלמהכ]{0,3}-?(\\d+(?:\\.\\d+)?|'+spelledNumber+')(?!\\p{L})','giu')))loose.add(number(m[1]))
  for(const m of text.matchAll(halfPeriod))periods.add(halfDays(m))
  for(const m of text.matchAll(dualPeriod)){periods.add(dual[m.groups!.dual]);numbers.add(2)}
  // "A week", "the whole month", "כבר חודש".
  for(const m of whole.matchAll(new RegExp('(?<![\\p{L}])[ושבלמהכ]{0,3}(minute|hour|day|week|month|year|דקה|שעה|יום|שבוע|חודש|שנה)(?!\\p{L})','giu')))periods.add(daysOf(1,m[1]))
  for(const m of text.matchAll(time)){const g=m.groups!;times.add(clock(Number(g.hour??g.hour2),Number(g.minute??0)))}
  for(const n of numbers)if(Number.isInteger(n)&&n<=24)times.add(clock(n,0))
  // "15% of 3,800" makes 570, and 3,230 are left.
  const given=[...numbers]
  for(const m of text.matchAll(/(\d+(?:\.\d+)?) ?(?:%|percent|אחוז)/giu))for(const n of given){
    const part=n*Number(m[1])/100
    for(const value of [part,n-part,n+part])numbers.add(Math.round(value*100)/100)
  }
  for(const m of text.matchAll(new RegExp('('+spelledNumber+'|\\d{1,2}) ו?(חצי|רבע)|(half|quarter) (past|to) ('+spelledNumber+'|\\d{1,2})','giu'))){
    const hour=m[1]??m[5],n=/\d/u.test(hour)?Number(hour):valueOf(hour),part=/חצי|half/iu.test(m[2]??m[3])?30:15
    times.add(m[4]==='to'?(clock(n,0)+720-part)%720:clock(n,part))
  }
  if(/(?<!\p{L})(?:noon|midday|midnight)(?!\p{L})|צהריים|חצות/iu.test(text))times.add(0)
  for(const pattern of dates)for(const m of text.matchAll(pattern)){
    const day=Number(m.groups!.day),month=/\d/u.test(m.groups!.month)?Number(m.groups!.month):monthOf(m.groups!.month)
    if(!valid(day,month))continue
    found.add(key(day,month));months.add(month)
    const year=Number(m.groups!.year??0),at=year?new Date(year<100?2000+year:year,month-1,day):nearest(day,month,now)
    days.add(at.getDay());dated.add(at.getDay())
    if(year)years.add(at.getFullYear())
  }
  for(const m of sundayToo(text).matchAll(weekday)){const day=dayOf(m[0]);if(day!==undefined)days.add(day)}
  // From 4 to 7 December are three nights and four days. The month stands there once.
  for(const m of text.matchAll(new RegExp('(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)? ?(?:to|until|till|through|and|ו?עד|-) ?(?:ה-?)?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ב?('+monthNames+')(?!\\p{L})|(?<!\\p{L})('+monthNames+') (\\d{1,2})(?:st|nd|rd|th)? ?(?:to|until|till|through|and|-) ?(\\d{1,2})(?!\\d)','giu'))){
    const day=Number(m[1]??m[5]),month=monthOf(m[3]??m[4])
    if(valid(day,month))found.add(key(day,month))
  }
  const at=[...found].map(date=>{const [day,month]=date.split('/').map(Number);return +nearest(day,month,now)})
  for(const a of at)for(const b of at){const apart=Math.round((b-a)/864e5);if(apart>0&&apart<=60)periods.add(apart).add(apart+1)}
  // "בימי שני ורביעי".
  for(const m of text.matchAll(/(?<![א-ת])[בלמ]?ימי((?: ו?(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת),?)+)/gu))for(const name of m[1].split(/[ ,]+/u)){const day=dayOf(name.replace(/^ו(?=רא|שנ|של|רב|חמ|שי|שב)/u,''));if(day!==undefined)days.add(day)}
  for(const [name,offset] of relative)if(name.test(text)){
    const at=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset)
    found.add(key(at.getDate(),at.getMonth()+1));days.add(at.getDay())
  }
  for(const m of text.matchAll(/(?<!\d)(?:19|20)\d\d(?!\d)/gu))years.add(Number(m[0]))
  const inMonths=new Set([...months,now.getMonth()+1])
  for(const m of text.matchAll(new RegExp('(?<!\\p{L})[ושבלמהכ]{0,3}('+monthNames+')(?!\\p{L})','giu')))inMonths.add(monthOf(m[1]))
  return {text:text.toLowerCase(),loose,compact:text.replace(/[^\d]+/gu,' '),months,inMonths,numbers,periods,times,dates:found,days,dated,years}
}

// People and offices that need no name.
const generic=/^(?:sir|madam|all|everyone|everybody|friends?|family|team|neighbou?rs?|parents?|customers?|guests?|colleagues?|members?|residents?|landlord|landlady|tenants?|hiring|manager|teacher|teachers|doctor|staff|there|dear|valued|book|club|bro|sis|mate|buddy|pal|guys|folks|darling|honey|sweetheart|mom|mum|dad|grandma|grandpa|sister|brother|uncle|aunt|editor|council|hosts?|organi[sz]ers?|crew|company|board|office|department|committee|support|service|the|my|our|your|you|to|and|of|from|for|with|love|warm|kind|best|regards|sincerely|yours|thanks|thank|signature|signed|name|address|phone|email|date|management|department)$/iu
const said=(name:string,known:Said)=>new RegExp('(?<![\\p{L}])[ושבלמהכ]{0,3}'+name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')+"(?:'s|s)?(?![\\p{L}])",'iu').test(known.text)
const closing=/^(?:בברכה|בברכת [א-ת]+|בתודה(?: מראש)?|תודה(?: רבה| מראש)?|בכבוד רב|באהבה|בידידות|בהערכה|בחיבה|שלך|שלכם|בברכת חברים|(?:(?:kind|best|warm|many) )?(?:regards|wishes)|sincerely|(?:yours|best)(?: (?:sincerely|truly|faithfully))?|respectfully|(?:with )?(?:all my |much )?love|thanks(?: again| so much)?|thank you|cheers|warmly)(?: רבה)?[,.!]*$/iu
/** "Best," and nothing below it: the name is still missing. A message may end with "Thanks!". */
function unsigned(text:string){
  const last=text.trimEnd().split('\n').at(-1)!.replace(/[*_]+/gu,'').trim()
  return closing.test(last)&&!/[.!]$/u.test(last)&&!/^(?:ב?תודה|thank|cheers|שלך|שלכם)/iu.test(last)
}
/** The name below an earlier text of the conversation, as the person wrote it. */
export function signedName(messages:Message[]){
  const given=messages.filter(m=>m.role==='user').map(m=>m.content).join('\n')
  for(const m of [...messages].reverse()){
    if(m.role!=='assistant')continue
    const lines=(m.writing?.body??m.content).split('\n').map(line=>line.replace(/[*_]+/gu,'').trim()).filter(Boolean),name=lines.at(-1)??''
    if(closing.test(lines.at(-2)??'')&&/^\p{L}[\p{L}'"-]+(?: \p{L}[\p{L}'"-]+){0,3}$/u.test(name)&&given.includes(name))return name
  }
}
const streets=/(?<![א-ת])[ושבלמהכ]{0,2}((?:רחוב|שדרות) ([א-ת][א-ת'-]{2,}))(?![א-ת])/gu
const noStreet=/^(?:ה?(?:זה|ראשי|שקט|צר|סמוך|קרוב|מגורים|אחר|מדרחוב)|(?:חד|דו)-.*|ללא|אחד|כאן|אשר|הוא|היא|אינ(?:ם|ן|ו|ה|נו|נה)|אין|היו|היה|היית?ה|יהיו|יהיה|כדי|במשך|מאז|כבר|עדיין|בין|לפני|אחרי|לאחר|מתחת|מול|ליד|ב(?:יום|לילה|ערב|בוקר|עיר|שכונה|זמן|גלל|של|רחוב)|ש(?:לא|לנו|לי|לך|לכם|לו|לה|להם|בו|בה|אינ.*|ה.*)|וה.*)$/u

function names(text:string,context:Said){
  const found:string[]=[]
  const add=(name:string,shown=name)=>{if(!generic.test(name)&&!said(name,context))found.push(shown.trim())}
  for(const m of text.matchAll(/(?<![א-ת])[ולהב]{0,2}(?:משפחת|מר|גברת|גב'|ד"ר|פרופ'|עו"ד) (?!וקרובי|וחבר|ה(?:כלה|חתן|נפטר|מנוח|ילד|תלמיד|דייר|שכן|לקוח|עובד))([א-ת][א-ת'-]{2,})/gu))add(m[1],m[0].replace(/^[ולהב]{1,2}(?=משפחת|מר |גברת|גב'|ד"ר|פרופ'|עו"ד)/u,''))
  // The small model signed as the team of this app.
  if(/(?<!\p{L})SOULDEX(?!\p{L})/iu.test(text))add('SOULDEX')
  // "הרב לוי", but not "העניין הרב במשרה".
  for(const m of text.matchAll(/(?:^|[,:(] ?|(?<![א-ת])(?:לכבוד|כבוד|אל|עם|את|של|מאת|בשם) )(הרב ([א-ת][א-ת'-]{2,}))/gmu))add(m[2],m[1])
  for(const m of text.matchAll(/\b(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.? (\p{Lu}[\p{L}'-]+)/gu))add(m[1],m[0])
  for(const m of text.matchAll(/^(?:Dear|Hi|Hello|Hey),? (\p{Lu}[\p{L}'-]+)(?: (\p{Lu}[\p{L}'-]+))?\s*[,!:]/gmu))
    // "Dear Banking Team" names an office.
    if(!m[2])add(m[1]);else if(!generic.test(m[2])){add(m[1]);add(m[2])}
  // "My son, Ethan", when nobody said what he is called.
  for(const m of text.matchAll(/\b(?:[Mm]y|[Oo]ur) (?:\p{Ll}+ )?(?:son|daughter|husband|wife|partner|brother|sister|mother|father|child|grandson|granddaughter|niece|nephew|cousin|friend|dog|cat)(?:,| named| called)? (\p{Lu}\p{Ll}{2,})(?!\p{L})/gu))
    if(dayOf(m[1])===undefined&&!new RegExp('^(?:'+monthNames+')$','iu').test(m[1]))add(m[1])
  // The signature is the line after the closing words.
  const lines=text.split('\n').map(line=>line.replace(/^[\s>#*-]+|[\s*]+$/gu,'')).filter(Boolean)
  const end=lines.map(line=>closing.test(line)).lastIndexOf(true)
  if(end>=0&&end>=lines.length-5)for(const line of lines.slice(end+1,end+3)){
    if(line.length>40||/[\d@:.]/u.test(line)||line.split(' ').length>4)continue
    const parts=line.split(/[ ,]+/u).filter(part=>part&&!/^(?:ה?משפח[הת]|של|the|family)$/iu.test(part))
    if(!parts.length)continue
    if(parts.every(w=>/^\p{Lu}[\p{L}'-]+$/u.test(w))){if(!parts.some(w=>generic.test(w)))for(const w of parts)add(w,line)}
    else if(parts.length<=2&&parts.every(w=>/^(?!ה|ועד|צוות|כל|אבא|אמא|סבא|סבתא|אח|בן|בת|נכד|דייר|שכן|חבר|מנהל|לקוח|תושב|עובד|מורה|הורה|חתימה|שם|תאריך|טלפון|כתובת)[א-ת'-]{2,}$/u.test(w)))for(const w of parts)add(w,line)
  }
  // "רחוב עמק", "Mill Road". Not "רחוב שקט", "the lamps in the street are not working" or "the main road".
  for(const m of text.matchAll(streets))if(!noStreet.test(m[2]))add(m[2],m[1])
  for(const m of text.matchAll(/\b((\p{Lu}[\p{L}'-]+) (?:Street|Road|Lane|Avenue|Drive|Boulevard))\b/gu))if(!/^(?:The|Main|High|This|Our|Your|My|Every|Each|Dear)$/u.test(m[2]))add(m[2],m[1])
  // "מיכל, בת דודה של יעל" as the last line.
  const sender=/^([א-ת][א-ת'-]+), (?:ה?(?:בת|בן|אח|אחות|חבר|חברה|דוד|דודה|נכד|נכדה|שכן|שכנה)|אחיך|אחותך|בנך|בתך)(?![א-ת])/u.exec(lines.at(-1)??'')
  if(sender)add(sender[1])
  return found
}

/** The next word belongs to a number, "14 business days" or "שנתיים אחריות". */
function withNoun(text:string,end:number){
  const next=/^ ((?:(?!(?:and|or|of|to|in|on|at|by|for|from|with|the|a|an|is|are|was|were|will|that|if|as|per|של|על|עם|או|אם|כי|גם|לא|זה|זו|הוא|היא|הם|יש|אין|היה|היו|כבר|רק|עד|אבל|לפני|לאחר|אחרי|בין|בסך|מ[המ][א-ת]{2,}|לפחות|בלבד|בערך|החל|מיום|כולל|ללא)(?!\p{L}))[\p{L}'"-]{3,}))/u.exec(text.slice(end))
  return next?' '+next[1]:''
}

// The amounts of a shopping or packing list are the suggestion that was asked for.
const amountsWanted=/(?<!\p{L})(?:shopping|grocer(?:y|ies)|packing|ingredients?|recipe|menu|what to (?:buy|bring|pack))(?!\p{L})|קניות|מצרכים|מתכון|תפריט|לארוז|אריזה|מה (?:לקנות|להביא|לקחת)|רשימת (?:ציוד|מה)/iu
/** Gaps that the user has to fill in, as they are written in the text. */
export const gaps=(text:string,given:string)=>{
  const asked=clean(given).toLowerCase()
  return [...new Set([...clean(text).matchAll(placeholder)].map(m=>m[0].trim()))].filter(gap=>!asked.includes(gap.toLowerCase()))
}

// A Chinese or Korean syllable in the middle of a Hebrew sentence. A text in
// another language has many of them and was asked for.
const foreign=/[^\s,.;:!?()"]*(?=[^\p{Script=Latin}\p{Script=Hebrew}\p{Script=Common}])\p{L}[^\s,.;:!?()"]*/gu
const prefixed=/^[ושכלמבה]{1,3}(?:\p{Script=Latin}*\p{Lu}\p{Script=Latin}*|pdf|sms|e?mail|whatsapp|zoom|excel|word|app|link|online|wi-?fi|web|usb|android|google|facebook|instagram|waze|bit|paypal)$/u
function strayLetters(text:string,given:string){
  // "רעındaki" is half a word in another language, and "וwon" too. "בWhatsApp" and "ה-SMS" are not.
  const halves=[...text.matchAll(/(?<![\p{L}\d@._/-])(?:[א-ת]+\p{Script=Latin}[\p{L}]*|\p{Script=Latin}+[א-ת][\p{L}]*)(?![\p{L}\d@]|\.\p{L})/gu)].filter(m=>!prefixed.test(m[0])&&!given.includes(m[0])).map(m=>({at:m.index,text:m[0]}))
  const letters=text.match(/\p{L}/gu)?.length??0,other=text.match(/(?=[^\p{Script=Latin}\p{Script=Hebrew}\p{Script=Common}])\p{L}/gu)?.length??0
  if(!other||other*8>letters||/(?=[^\p{Script=Latin}\p{Script=Hebrew}\p{Script=Common}])\p{L}/u.test(given))return halves
  return [...halves,...[...text.matchAll(foreign)].map(m=>({at:m.index,text:m[0]})).filter(m=>!halves.some(h=>h.at===m.at))]
}

/** Details of the text that nobody gave, as they are written there. */
export function unasked(text:string,given:string,now=new Date()){
  const found:{at:number,text:string}[]=[],context=known(given,now)
  let rest=clean(text)
  const full=rest
  // Every place is judged once, by the most exact kind first.
  const take=(pattern:RegExp,judge:(m:RegExpMatchArray)=>string|false|undefined)=>{
    rest=rest.replace(pattern,(...all)=>{
      const groups=typeof all.at(-1)==='object'?all.at(-1) as Record<string,string>:undefined
      const at=(groups?all.at(-3):all.at(-2)) as number
      const m=Object.assign([all[0]],{index:at,groups}) as RegExpMatchArray
      const shown=judge(m)
      if(shown===undefined)return all[0]
      if(shown)found.push({at,text:shown})
      return ' '.repeat(Math.max(0,all[0].length-1))+'\u0001'
    })
  }
  const bare=(s:string)=>s.trim().replace(/^[ושבלמהכ]{1,3}-?(?=\d)/u,'').replace(new RegExp('^ו(?=(?:'+words+')(?![א-ת]))','u'),'').replace(/^(?:ה|ב|ל|מ|וב|ול|ומ|וה|ש)(?=(?:יום|ימי|שבת|שעתיים|יומיים|שבועיים|חודשיים|שנתיים)(?![א-ת]))/u,'')
  // With the first half of a year before it, "20[year]".
  take(new RegExp('(?:(?<=\\s)\\d\\d)?(?:'+placeholder.source+')','giu'),()=>false)
  take(address,m=>context.text.includes(m[0].replace(/[.,;]+$/u,'').toLowerCase())?false:m[0].replace(/[.,;]+$/u,''))
  const today=key(now.getDate(),now.getMonth()+1)
  // A weekday next to its own date is judged with the date.
  const datedDays=known(full,now).dated
  dates.forEach((pattern,i)=>take(pattern,m=>{
    const g=m.groups!,day=Number(g.day),month=/\d/u.test(g.month)?Number(g.month):monthOf(g.month)
    if(!valid(day,month))return undefined
    // "1.1. Find a flat" is the number of a section.
    const before=rest.slice(rest.lastIndexOf('\n',m.index!-1)+1,m.index!)
    if(i===3&&/^[\s#>*_-]*$/u.test(before)&&(before.includes('#')||/^[.)]/u.test(rest.slice(m.index!+m[0].length))))return false
    // "2.5" can be a number. "7.30" is a time.
    if(i===3&&!context.dates.has(key(day,month))&&(context.numbers.has(Number(day+'.'+g.month))||g.month.length===2&&/\.(?:00|15|30|45)$/u.test(m[0])))return undefined
    const year=Number(g.year??0),full=year&&year<100?2000+year:year
    // "From 22 to 29 January" gives the month only once.
    if(context.dates.has(key(day,month))||context.months.has(month)&&context.numbers.has(day)||key(day,month)===today)
      return !full||context.years.has(full)||nearest(day,month,now).getFullYear()===full?false:bare(m[0])
    return bare(m[0])
  }))
  // "Use the code SORRY10." Somebody would try to use it.
  take(/(?<![\p{L}\d@#/.-])(?=[A-Z\d-]*[A-Z][A-Z\d-]*[A-Z])(?=[A-Z-]*\d)[A-Z\d][A-Z\d-]{3,}[A-Z\d](?![\p{L}\d-])/gu,m=>context.text.includes(m[0].toLowerCase())||/^COVID|^\d{1,2}[AP]M/u.test(m[0])?undefined:m[0])
  take(/(?<=(?:code|coupon|voucher|קוד|קופון)(?: is|:| הוא| הקוד)? ["'*]{0,3})[A-Z][A-Z\d-]{3,}(?![\p{L}\d-])/gu,m=>context.text.includes(m[0].toLowerCase())?false:m[0])
  // 60 became "6ת". A flat can be 4ב, so only when nobody wrote it.
  take(/(?<![\p{L}\d.,:/-])(?:[ושבלמהכ]{1,3}-)?(?<broken>\d{1,4}[א-ת])(?![\p{L}\d"'])/gu,m=>{const {broken}=m.groups!;return context.text.includes(broken)?false:broken})
  // "07911 1234-57" has the right digits. The gaps in a phone number mean nothing.
  take(/(?<![\p{L}\d.,:/-])[+(]?\d(?:[\d()+-]|\.(?=\d))*(?: (?:[\d()+-]|\.(?=\d))+){0,5}(?![\p{L}\d])/gu,m=>{const n=m[0].replace(/\D/gu,'');return n.length>8&&n.length<14&&holds(context.compact,n)?false:undefined})
  // The order 60417 became "604-17".
  take(/(?<![\p{L}\d.,:/-])(?<first>\d{1,6})-(?<second>\d{1,6})(?![\p{L}\d-])/gu,m=>{
    const {first,second}=m.groups!
    return first.length+second.length>3&&context.numbers.has(Number(first+second))&&!(context.numbers.has(Number(first))&&context.numbers.has(Number(second)))?m[0]:undefined
  })
  take(phone,m=>{
    const number=m[0].replace(/\D/gu,'')
    // An order number or a year is no phone number, but it is judged here in the same way.
    if(number.length<7)return undefined
    return holds(context.compact,number)?false:m[0].trim()
  })
  // A small number counts for little, but not in an address: "apartment 3". A floor can be given as "the third".
  take(/(?:(?<!\p{L})(?:flat|apartment|apt\.?|room)(?: (?:no\.?|number))? #?|(?<![א-ת])[ושבלמהכ]{0,2}(?:דירה|חדר)(?: (?:מספר|מס'))? )(?<place>\d)(?![\d.,:/-]*\d|[%\p{L}]| ?(?:חדרים|rooms?))/giu,m=>context.numbers.has(Number(m.groups!.place))?false:m[0].trim().replace(/^[ושבלמהכ]{1,2}(?=דירה|חדר)/u,''))
  take(time,m=>{
    const g=m.groups!,hour=Number(g.hour??g.hour2),minute=Number(g.minute??0)
    if(!g.half&&!g.half2&&context.numbers.has(Number(hour+'.'+(g.minute??'0'))))return false
    return context.times.has(clock(hour,minute))?false:m[0].trim()
  })
  // "Today is Friday" is right on a Friday.
  take(weekday,m=>{const day=dayOf(m[0].trim());return day===undefined?undefined:context.days.has(day)||datedDays.has(day)||day===now.getDay()&&saysToday.test(rest.slice(0,m.index))?false:bare(m[0])})
  // "Any inconvenience this may cause" is no month.
  take(bareMonth,m=>{const g=m.groups!;return m[0].endsWith(' may')||context.inMonths.has(monthOf(g.month??g.month2??g.month3))?false:m[0].trim()})
  take(hourAndMinutes,m=>[...context.periods].some(p=>sameTime(p,inAll(m)))?false:bare(m[0]))
  take(range,m=>context.numbers.has(Number(m.groups!.from))&&context.numbers.has(Number(m.groups!.to))?false:bare(m[0]))
  take(halfPeriod,m=>[...context.periods].some(p=>sameTime(p,halfDays(m)))?false:bare(m[0]))
  take(dualPeriod,m=>[...context.periods].some(p=>sameTime(p,dual[m.groups!.dual]))?false:bare(m[0])+withNoun(full,m.index!+m[0].length))
  take(countedPeriod,m=>{
    const g=m.groups!,count=/\d/u.test(g.count)?digits(g.count):valueOf(g.count),days=daysOf(count,g.unit)
    // "One day" and "the first year" are figures of speech.
    if(count===1||context.loose.has(count)||[...context.periods].some(p=>sameTime(p,days)))return false
    return bare(m[0])+withNoun(full,m.index!+m[0].length)
  })
  take(barePeriod,m=>{
    const days=daysOf(1,m.groups!.unit??m.groups!.unit2)
    return [...context.periods].some(p=>sameTime(p,days))?false:m[0].trim()
  })
  take(amount,m=>{
    const g=m.groups!,scale=(g.scale??g.scale2??'').trim(),value=digits((g.before??g.number).replace(/,$/u,''))*(/^(?:k|thousand|אלף)$/iu.test(scale)?1000:/^(?:million|מיליון)$/iu.test(scale)?1e6:1)
    if(context.numbers.has(value)||!g.before&&!/^(?:[$€£₪%‰]|percent|dollar|euro|pound|shekel|nis|ils|usd|eur|gbp|ש"ח|שקל|אחוז|דולר|יורו|אירו)/iu.test(g.unit??'')&&amountsWanted.test(given))return false
    // The number of a list entry or a small count without a unit.
    const start=rest.lastIndexOf('\n',m.index!-1)+1
    if(!g.before&&!g.unit&&(value<10||/^[\s#>*-]*$/u.test(rest.slice(start,m.index!))&&/^[.)]/u.test(rest.slice(m.index!+m[0].length))))return false
    if(value>=1900&&value<=2100&&!g.before&&!g.unit&&Math.abs(value-now.getFullYear())<=1)return false
    return bare(m[0])+(g.unit||g.before?'':withNoun(full,m.index!+m[0].length))
  })
  for(const m of rest.matchAll(new RegExp('(?<![\\p{L}\\d])('+spelledNumber+')(?!\\p{L}) (?<unit>percent|dollars?|euros?|pounds?|shekels?|people|guests|שקלים|שקל|אחוזים|אחוז|דולר|אנשים|אורחים)(?!\\p{L})','giu')))
    if(!context.numbers.has(valueOf(m[1]))&&!(valueOf(m[1])===2&&/people|אנשים/iu.test(m[2])))found.push({at:m.index,text:m[0]})
  for(const name of names(full,context))found.push({at:full.indexOf(name),text:name})
  for(const m of strayLetters(full,clean(given)))found.push(m)
  for(const claim of worldClaims(full,given))found.push({at:full.indexOf(claim),text:claim})
  const shown:string[]=[]
  for(const item of found.sort((a,b)=>a.at-b.at)){
    const value=item.text.replace(/\s+/gu,' ').replace(/^[,;:\s]+|[,;:.\s]+$/gu,'')
    if(value&&!shown.some(x=>x.toLowerCase()===value.toLowerCase()||x.includes(value)&&value.length>2))shown.push(value)
  }
  return shown
}

const dayName='(?:יום (?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)|(?:sun|mon|tues|wednes|thurs|fri|satur)day)'
// "היום, 5 באוגוסט 2024", and a line with nothing but the date.
// "היום, שני, 15 באוגוסט 2024" stood in most letters of the small model about something that began on a Monday.
const beforeDate='(?:'+dayName+'|(?<![א-ת])(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת))'
const saysToday=new RegExp('(?<!\\p{L})(?:היום|today(?: is)?)[,:]? (?:'+beforeDate+',? )?$','iu')
// "היום, יום שלישי, 2024" has a day and a year, but no date.
const todayIs=new RegExp('((?<!\\p{L})(?:היום|today(?: is)?)[,:]? )('+dayName+')(?!\\p{L}|,? ?(?:ה-?|ב-?)?\\d{1,2}(?!\\d)|,? (?:'+monthNames+'))(?:(,? )(20\\d\\d)(?!\\d))?','giu')
const onlyDate=new RegExp('^[\\s*_]*(?:(?:תאריך|date)[\\s*_]*:[\\s*_]*)?(?:'+dayName+',? )?$','iu')
const greeting=/^[\s*_]*(?:שלום|היי|הי|יקיר|dear|hi|hello|good (?:morning|afternoon|evening))(?!\p{L})/imu
const receiver=/^[\s*_]*(?:לכבוד|אל|ל(?:בעל[תי]?|מנהל[תי]?|הנהלת|צוות|וועד|חברת|עיריית|מחלקת|משרד)|to)(?!\p{L})/imu
const signOff=/^[\s*_]*(?:בברכה|בכבוד רב|בתודה|תודה|(?:yours )?sincerely|(?:kind |best |warm )?regards|best|thank(?:s| you)|yours)(?!\p{L})/imu
// These are read on another day than the one on which they are written.
const otherDay=/(?<!\p{L})(?:speech|toast|eulogy|ceremony|opening|invit\p{L}*|(?:birthday|greeting|wedding|thank[- ]you|christmas|condolence) card|greetings?|birthday|wedding|anniversary|party)(?!\p{L})|(?<![א-ת])[ושהלמכ]{0,2}(?:נאום|הספד|טקס|השקה|השקת|חנוכת|פתיחה|פתיחת|ברכה|ברכת|ברכות|הזמנה|הזמנת|הזמנות|יום[- ]הולדת|חתונה|חתונת|בר[- ]מצווה|בת[- ]מצווה|מסיבה|מסיבת)(?![א-ת])/iu
/** The date of a letter is the day it is written. The local model does not know
 * that day and writes one from its training. The app knows it. */
function letterDate(text:string,given:Said,now:Date){
  if(otherDay.test(given.text))return text
  const hebrew=(part:string)=>/[א-ת]/u.test(part),named=(old:string,options:Intl.DateTimeFormatOptions)=>new Intl.DateTimeFormat(hebrew(old)?'he-IL':'en-US',options).format(now)
  dates.slice(0,3).forEach((pattern,i)=>{
    for(const m of [...text.matchAll(pattern)].reverse()){
      const g=m.groups!,numeric=i===2,day=Number(g.day),month=numeric?Number(g.month):monthOf(g.month),short=Number(g.year??0),year=short&&short<100?2000+short:short
      // 08/05/2024 can be read in two ways, only Hebrew always begins with the day.
      if(!valid(day,month)||given.dates.has(key(day,month))||numeric&&!/[א-ת]/u.test(text))continue
      const start=text.lastIndexOf('\n',m.index-1)+1,end=m.index+m[0].length,above=text.slice(0,start),head=text.slice(start,m.index),below=text.slice(end)
      const past=!!year&&new Date(year,month-1,day)<new Date(now.getFullYear(),now.getMonth(),now.getDate())
      // The line stands above the greeting or below the name, not among the details of a party.
      const outside=!greeting.test(above)&&(greeting.test(below)||receiver.test(text))||signOff.test(above)
      if(!saysToday.test(head)&&!(past&&outside&&onlyDate.test(head)&&/^[\s*_.,]*$/u.test(below.split('\n')[0])))continue
      const today=String(now.getDate()),order=numeric?['day','month','year']:['day','year']
      let n=0
      const written=m[0].replace(/\d+/gu,old=>{
        const part=order[n++]
        return part==='day'?today:part==='month'?String(now.getMonth()+1).padStart(old.length,'0'):String(now.getFullYear()).slice(-old.length)
      }).replace(numeric?/$^/u:g.month,old=>named(old,{month:hebrew(old)||old.length>4?'long':'short'}))
        .replace(/(?<=\d)(?:st|nd|rd|th)(?!\p{L})/iu,/(?<!1)[123]$/u.test(today)?['st','nd','rd'][Number(today.at(-1))-1]:'th')
      text=above+head.replace(new RegExp(beforeDate+'(?=,? $)','iu'),old=>named(old,{weekday:'long'}))+written+below
    }
  })
  return text.replace(todayIs,(whole:string,says:string,day:string,gap='',year='')=>given.days.has(dayOf(day)!)?whole:
    says+named(day,{weekday:'long'})+gap+(year&&!given.years.has(Number(year))?String(now.getFullYear()):year))
}

/** The person wrote "31 January". The local model does not know what day it is
 * and makes it "31 January 2024". The date goes back to what the person wrote.
 * `before` is the version that is changed: the person may have edited it. */
export function datesAsGiven(text:string,messages:Message[],before='',now=new Date()){
  const given=known([...messages.filter(m=>m.role==='user').map(m=>m.content),before].join('\n'),now)
  text=letterDate(text,given,now)
  for(const pattern of dates.slice(0,3))text=text.replace(pattern,(...all)=>{
    const g=all.at(-1) as Record<string,string|undefined>,written=all[0] as string
    if(!g.year)return written
    const day=Number(g.day),month=/\d/u.test(g.month!)?Number(g.month):monthOf(g.month!),short=Number(g.year),year=short<100?2000+short:short
    const added=valid(day,month)&&given.dates.has(key(day,month))&&!given.years.has(year)&&nearest(day,month,now).getFullYear()!==year
    return added?written.replace(/(?:,? |[./-])\d{2,4}$/u,''):written
  })
  return text
}

const most=4
const listed=(details:string[],locale:Locale)=>{
  // "And 1 more" is as long as the detail itself.
  const shown=details.length===most+1?details:details.slice(0,most),more=details.length-shown.length
  return shown.map(x=>locale==='he'&&!/[א-ת]/u.test(x)||locale!=='he'&&/[א-ת]/u.test(x)?'\u2068'+x+'\u2069':x).join(', ')+
    (more?(locale==='he'?' ועוד ':' and ')+more+(locale==='he'?'':' more'):'')
}
/** One line for the reader, in the language of the request. */
export function checkLine(details:string[],locale:Locale,open:string[]=[]){
  const he=locale==='he',parts:string[]=[]
  if(open.length)parts.push((he?'נשאר להשלים: ':'Still to fill in: ')+listed(open,locale)+'.')
  if(details.length)parts.push((he?'כדאי לבדוק: ':'Worth checking: ')+listed(details,locale).replace(/(?<!…)$/u,'.')+' '+
    (he?(details.length>1?'הפרטים האלה לא הופיעו':'זה לא הופיע')+' בבקשה שלך.':(details.length>1?'These were':'This was')+' not in your request.'))
  return parts.length?parts.join(' '):undefined
}

/** The line for a finished text. Everything the person wrote in the whole
 * conversation counts as given. The answers of the model do not. */
export function checkText(text:string,messages:Message[],known:string[]=[],now=new Date()){
  const asked=messages.filter(m=>m.role==='user').map(m=>m.content),last=asked.at(-1)??'',given=[...asked,...known].join('\n')
  const locale=/[א-ת]/u.test(last)||!/[a-z]/iu.test(last)&&/[א-ת]/u.test(text)?'he':'en'
  const open=gaps(text,given)
  if(!open.length&&unsigned(text))open.push(locale==='he'?'השם שלך':'your name')
  return checkLine(unasked(text,given,now),locale,open)
}

// "8,848 metres", "£12,570" and "20%" inform. Invented dates, weekdays and times
// belong to a letter, and the line below it names them.
const dated=new RegExp('(?:'+monthNames+')(?!\\p{L})|'+weekday.source+'|'+time.source+'|(?<![\\d.,])\\d{1,2}[./]\\d{1,2}(?:[./]\\d{2,4})?$','iu')
const figure=(detail:string)=>/\d/u.test(detail)&&/[^\d\s\u2066-\u2069.,:–-]/u.test(detail)&&!dated.test(detail)
/** The text of a harmless looking request can still state facts about the world,
 * or be full of figures and laws that nobody gave. Then the sentence about unverified
 * details stands below it. */
export function needsMemoryNote(text:string,messages:Message[],known:string[]=[],now=new Date()){
  const given=[...messages.filter(m=>m.role==='user').map(m=>m.content),...known].join('\n')
  return informs(text,given).length>0||unasked(text,given,now).filter(figure).length+worldClaims(text,given).length>=3
}
