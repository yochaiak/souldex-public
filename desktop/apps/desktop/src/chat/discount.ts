import {bare,plain,sentences} from './correctionRequest'
import {valuesIn,type Value} from './factValues'
import {fold,hebrewText} from './personName'

// "Give them a 10% discount." next to an offer with one total. A small model often
// gets the new total wrong. Here the program calculates it, writes the discount and
// the new total below the old one and leaves every other line alone.

type Doc={title:string,body:string}
export type Discount={percent?:number,amount?:Value}

const says=/(?<!\p{L})(?:discounts?|rebate|off|cheaper|deduct|subtract|knock|lower|reduce|decrease|less|הנח(?:ה|ת)|תוריד|תורידי|הורד|הורידי|להוריד|נוריד|תפחית|תפחיתי|הפחת|להפחית|תוזיל|תוזילי|הוזל|להוזיל|זול יותר)(?!\p{L})/iu
// With any other word the request says more than this: "if they pay in cash", "on the walls".
const words=new Set(('give gives giving offer grant allow let let\'s get gets receive deserve take knock deduct subtract remove cut drop add include apply put make lower reduce decrease write mention discount rebate them him her they he she the a an of off for to from by with in on it this that is are be should shall must will would can could we i us you want like need please also now too then and extra special new final total price sum amount whole entire full everything all customer customers client clients family people offer quote bill invoice estimate document cheaper less overall '+
  'תן תני תנו תיתן תתן תתני ניתן ניתנת נתת לתת תעניק תעניקי להעניק תציע תציעי הצע הציעי להציע תעשה תעשי עשה עשי עשו לעשות נעשה תוריד תורידי הורד הורידי להוריד נוריד תפחית תפחיתי הפחת להפחית תוזיל תוזילי הוזל להוזיל תוסיף תוסיפי הוסף הוסיפי להוסיף תכניס תכניסי תכתוב תכתבי כתוב לכתוב מגיע מגיעה מקבלים מקבל מקבלת יקבלו יקבל תקבל שיקבלו לקבל צריכים צריך צריכה יש להם להן לו לה ללקוח ללקוחה ללקוחות למשפחה למשפחת לכולם לדיירים הנחה הנחת של על את המחיר מחיר מהמחיר במחיר הסכום סכום מהסכום הסך סך סה"כ הסה"כ מהסה"כ בסה"כ כל הכל הכול מהכל מהכול הכולל כולל הכלל הסופי סופי הצעה ההצעה מההצעה בהצעה להצעה מהצעת הצעת החשבון מהחשבון בחשבון החשבונית מהחשבונית בחשבונית בשבילם עבורם בשבילו בשבילה עבורו עבורה אני אנחנו רוצה רוצים אפשר בבקשה גם עוד עכשיו ב ל מ זה זול יותר שיהיה שתהיה יהיה תהיה עם בוא בואי בואו הם הן הוא היא ומגיע בגובה').split(' '))
const discountWord=/(?<!\p{L})(?:discounts?|rebate|הנח(?:ה|ת))(?!\p{L})/iu
/** The discount for the other side, when the message says nothing else. It is empty when the message names no value. */
export function discountIn(message:string,doc:Doc):Discount|undefined{
  const text=plain(message)
  if(text.length>160||text.split('\n').length>2)return
  const parts=sentences(text).map(bare).filter(part=>part.text)
  if(parts.length!==1||parts[0].asked||parts[0].title)return
  const said=parts[0].text,values=valuesIn(said).filter(value=>value.type!=='number'||/\d/u.test(value.text)),[value]=values
  const unnamed=!values.length&&!/\d/u.test(said)&&discountWord.test(said)&&/^(?:(?:please|let's|i want to|also|now) )*(?:give|offer|grant|add|apply|allow|תן|תני|תנו|תיתן|תתן|תתני|לתת|תעשה|תעשי|עשה|עשי|לעשות|תוסיף|תוסיפי|הוסף|להוסיף|תעניק|תעניקי|להעניק|תציע|תציעי|להציע)(?!\p{L})/iu.test(said)
  if(!unnamed&&(values.length!==1||value.type!=='percent'&&value.type!=='money'||!says.test(said)))return
  // "Lower it to $900" and "תוריד ל-2,700" name the new price.
  if(value&&/(?<!\p{L})(?:to|ל-?) ?$/iu.test(said.slice(0,value.start)))return
  // "I get 10% off" and "מגיע לי" are about the person who writes.
  if(/^(?:i|we)(?:'ve| have| had| just)* (?:get|got|have|had|receive|received|deserve|found|saw)(?!\p{L})|(?<!\p{L})(?:לי|לנו|קיבלתי|קיבלנו)(?!\p{L})/iu.test(said))return
  // "Give the Bergs …" names them as the greeting does. A line with a price is no greeting.
  const greeting=new Set((fold(doc.body.split('\n').filter(line=>line.trim()).slice(0,3).filter(line=>!/\d/u.test(line)&&(/,\s*$/u.test(line)||/^[\s*_]*(?:dear|hi|hello|hey|to|for|customer|client|לכבוד|שלום|היי|הי|עבור|לקוח|משפחת)(?!\p{L})/iu.test(line))).join(' ')).match(/\p{L}[\p{L}'"-]*/gu)??[]).flatMap(word=>[word,'ל'+word,word+'s']))
  const rest=fold(unnamed?said:said.slice(0,value.start)+' '+said.slice(value.end)).match(/\p{L}[\p{L}'"-]*|\d+/gu)??[]
  if(!rest.every(word=>words.has(word.replace(/-$/u,''))||greeting.has(word)))return
  if(unnamed)return {}
  const n=Number(value.key)
  return value.type==='money'?{amount:value}:n>0&&n<100?{percent:n}:undefined
}

export const totalLine=/(?<!\p{L})(?:(?:grand |final |overall )?total(?: (?:price|amount|cost|costs|due|sum|fee))?|amount due|סה["״]כ(?: לתשלום)?|סך[- ]?ה?כו?ל(?: לתשלום)?|(?:ה?מחיר|ה?סכום|ה?עלות) (?:ה?כוללת?|ה?סופית?|לתשלום))(?!\p{L})/iu
const partly=/sub-?total|before (?:tax|vat)|excl|without (?:tax|vat)|סכום ביניים|לפני מע|ללא מע|לא כולל/iu,after=/after (?:the )?discount|(?:אחרי|לאחר) ה?הנחה/iu,deposit=/deposit|advance|up front|down payment|instal|מקדמה|מראש|תשלום ראשון|תשלומים/iu
const tax=/(?<!\p{L})(?:vat|tax|gst)(?!\p{L})|מע["״]מ/iu
type Line={text:string,money:Value,label:string,at:number}
function moneyLine(text:string,words:RegExp):Omit<Line,'at'>|undefined{
  const label=text.match(words)?.[0],money=valuesIn(text).filter(value=>value.type==='money')
  return label&&money.length===1&&!/\.\d{3}(?!\d)/u.test(money[0].amount??'')?{text,money:money[0],label}:undefined
}
/** "$900" in the form of "$1,000" */
function likeMoney(n:number,like:Value){
  const cents=/\.\d/u.test(like.amount!)||!Number.isInteger(n),text=cents?n.toFixed(2):String(n)
  const group=/,\d{3}/u.test(like.amount!)||!/\d{4}/u.test(like.amount!)
  return like.text.replace(like.amount!,()=>group?text.replace(/^\d+/u,whole=>whole.replace(/\B(?=(?:\d{3})+$)/gu,',')):text)
}
const round=(n:number)=>Math.round(n*100+1e-6)/100

/** The document with the discount, or nothing when it has no single total. */
export function withDiscount(doc:Doc,wish:Discount,he:boolean):{doc?:Doc,content:string,open?:boolean}|undefined{
  const lines=doc.body.split('\n'),found=lines.flatMap((text,at)=>{const line=!partly.test(text)&&!after.test(text)&&moneyLine(text,totalLine);return line?[{...line,at}]:[]})
  if(found.length!==1)return
  if(wish.percent===undefined&&!wish.amount)return {content:he?'לא שיניתי כלום, כי לא ידוע מה גובה ההנחה. כתבו למשל: "תן להם 10% הנחה".':'I did not change anything, because I do not know how large the discount should be. Write for example: “Give them a 10% discount”.'}
  const [line]=found,base=Number(line.money.key),off=wish.percent!==undefined?round(base*wish.percent/100):Number(wish.amount!.key),left=round(base-off)
  if(!(off>0&&left>0)||wish.amount&&mark(wish.amount.currency)!==mark(line.money.currency))return
  const hebrew=hebrewText(line.text)||hebrewText(doc.title+doc.body)&&!/[a-z]/iu.test(line.label),share=wish.percent!==undefined?' ('+wish.percent+'%)':''
  const cents=!Number.isInteger(off)&&!/\.\d/u.test(line.money.amount!)?{...line.money,amount:line.money.amount!}:line.money
  const offText=likeMoney(off,cents),leftText=likeMoney(left,cents),baseText=line.money.text
  // An earlier discount is replaced, not added.
  const old=lines.map((text,at)=>({text,at})).filter(({text,at})=>at!==line.at&&Math.abs(at-line.at)<5&&valuesIn(text).some(value=>value.type==='money')&&(after.test(text)||/(?<!\p{L})(?:discount|הנחה)(?!\p{L})/iu.test(text)))
  const other=lines.some((text,at)=>at!==line.at&&!old.some(item=>item.at===at)&&/(?<!\p{L})(?:discounts?|הנחה|הנחת)(?!\p{L})/iu.test(text))
  if(other||old.length&&(old.length!==2||old.some(({at},i)=>at!==line.at+1+i)))return
  const labels=hebrew?['הנחה'+share,line.label+' אחרי הנחה']:['Discount'+share,line.label+' after discount']
  let added:string[]
  if(/^\s*\|/u.test(line.text)){
    const cells=line.text.trim().replace(/^\||\|$/gu,'').split('|'),labelAt=cells.findIndex(cell=>cell.includes(line.label)),moneyAt=cells.findIndex(cell=>cell.includes(line.money.text))
    if(labelAt<0||moneyAt<0||labelAt===moneyAt)return
    added=labels.map((label,i)=>'|'+cells.map((cell,at)=>at===labelAt?cell.replace(line.label,()=>label):at===moneyAt?cell.replace(line.money.text,()=>[offText,leftText][i]):' ').join('|')+'|')
  }else{
    const from=line.text.indexOf(line.label),before=line.text.slice(0,from),between=line.text.slice(from+line.label.length,line.money.start),behind=line.text.slice(line.money.end)
    // "The total price is $1,000." is a sentence and no line of its own.
    if(from>line.money.start||/\p{L}/u.test(before+between)||/[\p{L}\d]/u.test(behind))return
    added=labels.map((label,i)=>before+label+between+[offText,leftText][i]+behind.trimEnd())
  }
  const list=/^\s*(?:[-*+]\s|\|)/u.test(line.text),ending=/ {2,}$/u.test(line.text)||!list,rest=lines.slice(line.at+1+old.length)
  const block=[line.text.trimEnd(),...added].map((text,i,all)=>i<all.length-1&&ending?text+'  ':text)
  if(ending&&rest[0]?.trim())block[block.length-1]+='  '
  const body=[...lines.slice(0,line.at),...block,...rest].join('\n')
  // A deposit of 30% and a line with the VAT may no longer fit.
  const later=lines.find((text,at)=>at!==line.at&&(deposit.test(text)||tax.test(text))&&valuesIn(text).some(value=>value.type==='money'||value.type==='percent'))
  const q=(text:string)=>he?'"'+text+'"':'“'+text+'”',said=wish.percent!==undefined?wish.percent+'%':wish.amount!.text
  const shown=(text:string)=>text.replace(/\*\*|__|^\s*(?:[-*+]|\d+\.)\s+/gu,'').trim()
  return {doc:{title:doc.title,body},...(later?{open:true}:{}),content:(he?'הוספתי הנחה של '+said+' מתחת לסכום הכולל: '+baseText+' פחות '+offText+' הם '+leftText+'. שום דבר אחר לא השתנה, והגרסה הקודמת שמורה.':
    'I added a discount of '+said+' below the total: '+baseText+' minus '+offText+' is '+leftText+'. Nothing else was changed, and the earlier version is saved.')+
    (later?he?' כדאי לבדוק את השורה '+q(shown(later))+', היא נשארה כמו שהייתה.':' Please check this line, it is as before: '+q(shown(later))+'.':'')}
}
const mark=(currency:string|undefined)=>{
  const text=(currency??'').toLowerCase()
  return /^(?:\$|dollar|usd|דולר)/u.test(text)?'$':/^(?:€|eur|אירו|יורו)/u.test(text)?'€':/^(?:£|pound|gbp)/u.test(text)?'£':'₪'
}

/** For a discount that the model has to write, such as "10% off if they pay in cash". It gets the sums, because it often calculates them wrongly. */
export function discountSums(message:string,doc:Doc):string{
  const text=plain(message),values=valuesIn(text).filter(value=>value.type==='percent'||value.type==='money')
  if(!says.test(text)||values.length!==1||values[0].type!=='percent')return ''
  const percent=Number(values[0].key),amounts=[...new Map(valuesIn(doc.body).filter(value=>value.type==='money'&&!/\.\d{3}(?!\d)/u.test(value.amount??'')).map(value=>[value.key,value])).values()]
  if(!(percent>0&&percent<100)||!amounts.length||amounts.length>12)return ''
  return ' '+amounts.map(value=>{
    const off=round(Number(value.key)*percent/100)
    return percent+'% of '+value.text+' is '+likeMoney(off,value)+' and leaves '+likeMoney(round(Number(value.key)-off),value)+'.'
  }).join(' ')+' Use the matching amounts from this list and calculate no others.'
}
