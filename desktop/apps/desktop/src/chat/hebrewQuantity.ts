const words=new Map<string,number>([
  ['אפס',0],['אחד',1],['אחת',1],['שניים',2],['שנים',2],['שתיים',2],['שתים',2],['שני',2],['שתי',2],
  ['שלוש',3],['שלושה',3],['ארבע',4],['ארבעה',4],['חמש',5],['חמישה',5],['שש',6],['שישה',6],
  ['שבע',7],['שבעה',7],['שמונה',8],['תשע',9],['תשעה',9],['עשר',10],['עשרה',10],
])
const operations=new Map<string,'+'|'-'>([
  ['קניתי','+'],['קיבלתי','+'],['הוספתי','+'],['מכרתי','-'],['מסרתי','-'],['נתתי','-'],['איבדתי','-'],
])
const countableItems=new Set([
  'מחברות','ספרים','חוברות','דפים','עפרונות','עטים','מחקים','טושים','כיסאות',
  'כדורים','קוביות','קופסאות','תפוחים','אגסים','בננות','תפוזים','עוגיות',
])
const hebrewMarks=/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/gu
const count='(?:[0-9]{1,6}|[א-ת]{2,8})'
const noun='[א-ת]{2,24}'
const problem=new RegExp(
  `^(?:יש|היו) לי (?<initial>${count}) (?<item>${noun})[,.]? ו?(?<verb>[א-ת]{4,8}) (?<change>${count})`+
  `(?: (?<changedItem>${noun}))?[.] כמה (?<askedItem>${noun}) (?<question>יש לי|נשארו לי)`+
  `(?: עכשיו| כעת| בסך הכל| בסך הכול)?[?](?: ע(?:נה|ני|נו) (?<format>בספרה אחת בלבד|במספר בלבד|רק במספר|בספרות בלבד)[.]?)?$`,'u')

function quantity(value:string){
  return /^[0-9]+$/u.test(value)?Number(value):words.get(value)
}

export function hebrewQuantity(text:string):{expression:string,numberFormat?:'digit'|'number'}|undefined{
  // Only rewrite complete, single-item problems. Numerals and the checked
  // operation are the only user-supplied values sent to the exact solver.
  const parts=problem.exec(text.normalize('NFC').replace(hebrewMarks,'').replace(/\s+/gu,' ').trim())?.groups
  if(!parts||parts.askedItem!==parts.item)return
  // Only infer a missing noun for a known discrete item. A bare purchase
  // count cannot establish a price, a measure or a different target.
  if(parts.changedItem?parts.changedItem!==parts.item:!countableItems.has(parts.item))return
  const operation=operations.get(parts.verb)
  const initial=quantity(parts.initial),change=quantity(parts.change)
  if(!operation||initial===undefined||change===undefined)return
  if((operation==='-'&&change>initial)||(operation==='+'&&parts.question==='נשארו לי'))return
  const numberFormat=parts.format==='בספרה אחת בלבד'?'digit':parts.format?'number':undefined
  return {expression:`${initial}${operation}${change}`,numberFormat}
}
