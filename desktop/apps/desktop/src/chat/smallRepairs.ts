import type {Turn} from './pantheon'

// Slips of the local model that have only one right reading. Everything
// that is not certain stays as it was written.

const regular:Record<string,string>={'ך':'כ','ם':'מ','ן':'נ','ף':'פ','ץ':'צ'}
// "עםכם" is עמכם, "צילוםו" is צילומו. The letter had its end form before an ending was added.
const ending=/^([א-ת]+)([ךםןףץ])(ו|י|ה|ך|ם|ן|נו|כם|כן|הם|הן|יו|יה|יך|יי|ינו|יכם|יהם|יהן|ות|ים|ית)$/u
// Here the blank is missing, "שלוםרב" and "עםהילדים".
const apart=/^([ושה]{0,2}(?:שלום|היום))(רב|לך|לכם|לכן|לכולם|וברכה)$|^([וש]{0,2}(?:עם|גם|אם|אין|בין|כאן))(ה[א-ת]{3,})$/u
// "אם כן" and "אמכן" are both possible.
const unclear=/^[וש]?אםכן$/u
function word(value:string){
  if(unclear.test(value))return value
  const two=apart.exec(value)
  if(two)return (two[1]??two[3])+' '+(two[2]??two[4])
  const one=ending.exec(value)
  return one&&!/[ךםןףץ]/u.test(one[1])?one[1]+regular[one[2]]+one[3]:value
}

const phoneNumber=/(?<![\d\p{L}])(?:\+?\d{1,3}[ -]?)?(?:\(\d{1,4}\)[ -]?)?\d{2,4}[ -]\d{3,4}(?:[ -]?\d{2,4}){0,2}(?![\d\p{L}])|(?<![\d\p{L}])0\d{8,9}(?!\d)/gu
const token=/<\s*(?:phone(?: ?number)?|tel(?:ephone)?|טלפון|מספר טלפון)\s*>/giu

const otherNumber=/(?:\b(?:identity|id|passport|account|policy|order|reference|licen[cs]e)\b|זהות|ת["״]ז|דרכון|חשבון|פוליסה|הזמנה|אסמכתא|רישיון)[^\n.,;]*$/iu

// 050-1204567 for 050-1234567. When one number of the request is missing in the text, and the
// text holds one that nobody gave and that is almost the same, there is one right reading. Not when
// the person speaks of the digits or of an old number: "050-1234567 is wrong, the last digit is 9".
const otherDigits=/\bdigits?\b|\bend(?:s|ing)? (?:in|with|on)\b|\b(?:old|wrong|former|previous) (?:one|number|phone)\b|\b(?:number|\d) (?:is|was) (?:wrong|incorrect|outdated|my old)\b|\binstead of\b|ספר(?:ה|ות)(?![א-ת])|מסתיי[םמ]|נגמרת? ב|לא נכון|שגוי|טעות|(?<![א-ת])הישן(?![א-ת])|(?:המספר|הטלפון|הנייד) (?:הקודם|השתנה|שונה)|במקום (?=ה?מספר|ה?טלפון|[+\d])/iu
// "2025-2026" and the order 1234-5678 look the same, but the next one is another year or order.
// 05-12-2026 is a date.
const isPhone=(digits:string,written:string)=>(digits.length!==8||/^[+(0]/u.test(written))&&!/^\d{1,2}([ -])\d{1,2}\1\d{2,4}$/u.test(written)
function rightPhone(text:string,given:Turn[]){
  const numbers=(value:string)=>new Map([...value.matchAll(phoneNumber)].map(m=>[m[0].replace(/\D/gu,''),m[0]]))
  const last=given.filter(turn=>turn.role==='user').at(-1)?.content??'',asked=numbers(last),known=numbers(given.map(turn=>turn.content).join('\n')),written=numbers(text)
  const missing=[...asked.keys()].filter(n=>!written.has(n)),strange=[...written.keys()].filter(n=>!known.has(n))
  if(otherDigits.test(last)||missing.length!==1||strange.length!==1||!isPhone(missing[0],asked.get(missing[0])!)||missing[0].length!==strange[0].length||[...missing[0]].filter((digit,i)=>digit!==strange[0][i]).length>2)return text
  const own=asked.get(missing[0])!,found=written.get(strange[0])!
  // "ל+44 7700": the sign belongs to the number, also directly after a letter.
  return text.replaceAll(/^[+(]/u.test(own)&&text.includes(own[0]+found)?own[0]+found:found,()=>own)
}

// "07700 等123", "+44 7700 0789" and "050765432ת": in one place of the number a few digits are gone,
// doubled or another sign. When the number that the person gave stands nowhere in the text and one
// broken one does, there is one right reading. "07700 900***" and "ends in 123" stay.
const likeNumber=/(?<![\d+*])[+(]?\d(?:[\d()+-]|\.(?=\d)|\p{L}(?=\d)|(?<=\d)\p{L}(?!\p{L})){0,20}(?: (?:\p{L}(?= \d)|(?:[\d()+-]|\.(?=\d)|\p{L}(?=\d)|(?<=\d)\p{L}(?!\p{L})){1,20})){0,5}(?![\p{L}\p{N}*])/gu
function broken(found:string,right:string){
  const own=found.replace(/\D/gu,''),short=Math.min(own.length,right.length)
  let start=0,end=0
  while(start<short&&own[start]===right[start])start++
  while(end<short-start&&own.at(-1-end)===right.at(-1-end))end++
  return (own.length!==right.length||/\p{L}/u.test(found))&&start>2&&start+end>6&&right.length-start-end<(end?4:2)&&own.length-start-end<4
}
function wholePhone(text:string,given:Turn[]){
  const digits=(value:string)=>value.replace(/\D/gu,''),turns=given.filter(turn=>turn.role==='user').map(turn=>turn.content)
  // "Make it shorter" names no number. The last one that the person gave still counts.
  const asked=turns.map(turn=>new Map([...turn.matchAll(phoneNumber)].map(m=>[digits(m[0]),m[0]]))),at=asked.map(numbers=>numbers.size>0).lastIndexOf(true)
  if(at<0||turns.slice(at).some(turn=>otherDigits.test(turn)))return text
  // "07911 07911 123456": the first part twice.
  for(const [,written] of asked[at]){
    const twice=(/^[^ -]+[ -](?=.)/u.exec(written)?.[0]??'')+written
    if(twice!==written&&!turns.some(turn=>turn.includes(twice)))text=text.replaceAll(twice,()=>written)
  }
  // In "07911 123456 x 12" the number is there, and 12 belongs to something else.
  const all=[...text.matchAll(likeNumber)].map(m=>m[0]),whole=all.flatMap(found=>found.split(/ \p{L}(?= )/u)),said=given.flatMap(turn=>[...turn.content.matchAll(likeNumber)].map(m=>m[0]))
  const missing=[...asked[at]].filter(([number])=>!whole.some(found=>!/\p{L}/u.test(found)&&digits(found).includes(number.replace(/^0/u,'').slice(-9))))
  if(missing.length!==1||!isPhone(...missing[0]))return text
  // In "07700 90012 12 Main Street" only the first two parts are the phone number, as many as it has in the request.
  const size=missing[0][1].split(' ').length
  // "My number is 020 794 when you need me": the rest is gone. "07700 900 xxx" and "07700 900…" are meant like that.
  // After "hide the end of my number" the short one is right.
  const meant=turns.slice(at+1).some(turn=>/\b(?:number|phone|mobile|cell)\b|מספר|טלפון|נייד/iu.test(turn))||/\b(?:hide|mask|(?:part|beginning|start|half) of)\b|סתיר|רק (?:את )?(?:ה?חלק|ה?התחלה|תחילת)/iu.test(turns[at])
  const cutOff=(found:string)=>!meant&&missing[0][1].startsWith(found)&&/\d[ -]\d/u.test(found)&&digits(found).length>5&&text.split(found).slice(1).every(rest=>!/^[ -]?(?:[xX*#•·_?-]{2}|…|\.\.)/u.test(rest)&&!rest.slice(0,16).includes(missing[0][0].slice(-3)))
  const part=(found:string)=>{
    const parts=found.split(' '),same=parts.map((_,i)=>parts.slice(i,i+size)).filter(value=>value.length===size).map(value=>value.join(' '))
    return [...same,found].find(value=>broken(value,missing[0][0]))??(cutOff(found)?found:'')
  }
  const strange=new Set(all.map(part).filter(found=>found&&!said.some(number=>number===found||number.startsWith(found+' ')||number.endsWith(' '+found))))
  return strange.size===1?text.replaceAll([...strange][0],()=>missing[0][1]):text
}

// "העצitzים" for "העציצים": the model left the Hebrew script inside a word. When five letters are left
// and exactly one word of the conversation begins and ends with them, there is one right reading.
const halfWord=/(?<![\p{L}\p{M}\p{N}@/._-])([א-ת]*)((?:(?![א-ת])\p{L}\p{M}*)+)([א-ת]*)(?![\p{L}\p{M}\p{N}@/_-])/gu
function rightWord(text:string,given:Turn[]){
  let words:string[]|undefined
  return text.replace(halfWord,(found:string,start:string,foreign:string,end:string)=>{
    if(start.length+end.length<5)return found
    words??=[...new Set(given.filter(turn=>turn.role!=='system').flatMap(turn=>turn.content.match(/(?<![\p{L}\p{M}])[א-ת]+(?![\p{L}\p{M}])/gu)??[]))]
    // "לחברתMicrosoft" only lacks a blank.
    const fits=words.filter(word=>word.startsWith(start)&&word.endsWith(end)&&word.length>start.length+end.length+(end?0:1))
    return fits.length===1&&(end||!/\p{Lu}/u.test(foreign))?fits[0]:found
  })
}

// "נועה לındaki" for נועה לוי: too little is left of the word itself, but the word before it stands there too.
// When exactly one word of the conversation begins like this after that same word, it is the one.
const shortWord=/(?<=(?<![\p{L}\p{M}\p{N}])([\p{L}\p{M}"'׳״]+)[ \u00a0])([א-ת]+)(?![א-ת])\p{L}+(?![\p{L}\p{M}\p{N}@/_.-]*[@/_])/gu
// "הZoom" and "הPDF" are written like this on purpose, so a capital letter is no damage. After "ה" or "ב" alone nothing
// tells which word was meant. There only a title before it counts, or the end of a line with letters of a third language.
const onlyPrefix=/^[ושהבלכמ]{1,3}$/u,title=/^(?:מר|גב['׳]?|גברת|ד["״]ר|פרופ['׳]?|הרב|משפחת)$/u
function wordAfter(text:string,given:Turn[]){
  if(!/[א-ת](?![א-ת])\p{L}/u.test(text))return text
  const words=given.filter(turn=>turn.role!=='system').map(turn=>turn.content).join('\n')
  return text.replace(shortWord,(value:string,before:string,start:string,at:number)=>{
    const rest=value.slice(start.length),ends=/^[ .,!?]*(?:\n|$)/u.test(text.slice(at+value.length))
    if(words.includes(value)||/\p{Lu}/u.test(rest)||onlyPrefix.test(start)&&!title.test(before)&&(!ends||/^[a-z]+$/u.test(rest)))return value
    const found=new Set([...words.matchAll(/(?<![\p{L}\p{M}\p{N}])([\p{L}\p{M}"'׳״]+)[ \u00a0](?=([א-ת]+)(?![\p{L}\p{M}\p{N}"׳״@/_-]))/gu)].filter(m=>m[1]===before&&m[2].startsWith(start)&&m[2]!==start).map(m=>m[2]))
    return found.size===1?[...found][0]:value
  })
}

/** `given` is what the model was given. Its words stay as they are there. */
export function smallRepairs(text:string,given:Turn[]){
  const asked=given.filter(turn=>turn.role==='user').map(turn=>turn.content).join('\n')
  if(text.search(token)>=0&&asked.search(token)<0){
    const numbers=new Map([...asked.matchAll(phoneNumber)].map(m=>[m[0].replace(/\D/gu,''),m[0]] as const).filter(number=>isPhone(...number)))
    // "Identity number: <phone>" asks for another number.
    if(numbers.size===1)text=text.replace(token,(found,at:number)=>otherNumber.test(text.slice(Math.max(0,at-30),at))?found:[...numbers.values()][0])
  }
  text=wordAfter(rightWord(wholePhone(rightPhone(text,given),given),given),given)
  if(!/[ךםןףץ][א-ת]/u.test(text))return text
  let code=false
  return text.split('\n').map(line=>{
    if(/^\s*(?:```|~~~)/u.test(line))code=!code
    return code?line:line.replace(/(?<![\p{L}\p{M}\p{N}"'׳״`/@._-])[א-ת]+[ךםןףץ][א-ת]+(?![\p{L}\p{M}\p{N}"׳״`/@_-])/gu,value=>asked.includes(value)?value:word(value))
  }).join('\n')
}
