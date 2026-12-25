import {familyName,firstName} from './firstNames'

const words=/^(?:an?|be|by|do|he|her|him|his|in|it|me|my|no|on|or|so|she|to|up|us|we|you|best|good|new|old|right|wrong|prices?|days?|pages?|streets?|letters?|lists?|words?|names?|dates?|notes?|cards?|posts?|total|amount|places?|titles?|times?|numbers?|signs?|lines?|files?|forms?|roads?|שלי|שני|גבי)$/iu
const calendar=/^(?:january|february|march|april|may|june|july|august|september|october|november|december|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/iu
const greeted=/(?<![\p{L}\p{N}])(?:(?:[Dd]ear|DEAR|[Hh]i|[Hh]ello|[Hh]ey|M(?:r|rs|s|iss)|Dr|Prof)\.?\s+(?:(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.?\s+)?)(\p{Lu}[\p{L}'’-]*)(?![\p{L}\p{N}])/gu
const pairOfNames=/(?<=(?<![\p{L}\p{N}])(\p{Lu}[\p{L}'’-]+) )(\p{Lu}[\p{L}'’-]*)(?![\p{L}\p{N}])/gu
const greetedHebrew=/(?:^|\n)[\s>*_#]*([א-ת]{2,}) (?:[א-ת'"״׳-]{2,} )?ה?יקרה?(?![א-ת])|(?<![א-ת])(?:שלום|היי|הי|לכבוד|גברת|גב'|גב׳|מר|ד"ר|ד״ר) ([א-ת]{2,})(?![א-ת])|(?<![א-ת])ו?([א-ת]{2,}) ([א-ת'"״׳-]{2,})(?![א-ת])/gu
/** People in a text whose name is an ordinary word as well: "Dear Page," "Dana Price", "שלי היקרה". */
export function wordNames(text:string):string[]{
  const found=new Set<string>(),add=(word?:string)=>{if(word&&(words.test(word)||calendar.test(word)))found.add(word)}
  for(const match of text.matchAll(greeted))add(match[1])
  for(const match of text.matchAll(pairOfNames))if(firstName(match[1])==='name')add(match[2])
  // The name under a letter
  const last=text.trimEnd().split('\n').at(-1)!.replace(/^[\s>*_]+|[\s*_,.]+$/gu,'').split(' ')
  if(last.length<3)last.forEach(add)
  for(const match of text.matchAll(greetedHebrew)){add(match[1]);add(match[2]);if(match[4]&&familyName(match[4]))add(match[3])}
  return [...found]
}
const oldName=(name:string)=>/[א-ת]/u.test(name)
  ?'(?<=(?:(?<![א-ת])(?:(?:תחליפ?[יו]?ף?|החלף|החליפ[יו]|להחליף|תשנ[היו]|שנ[היו]|לשנות|תתקנ?[יו]?|תתקן|תקן|לתקן|תעדכנ?[יו]?|תעדכן|לעדכן)(?: את)?(?: השם)?|במקום|(?:ו|אלא )?לא(?: את| עבור| בשביל| של| אל)?|ולא|כתבתם?|כתוב|מופיע|רשום) (?:[למ]-?)?)|^)'+name+'(?=[.,;!]?$|[,;] | )'
  :'(?<=(?<!\\p{L})(?:[Ii]nstead of|[Rr]ather than|[Ii]n place of|[Nn]ot|[Nn]ot for|[Nn]ot to|(?:[Cc]hange|[Rr]eplace|[Ss]wap|[Cc]orrect|[Rr]ename|[Uu]pdate|[Ff]ix|[Tt]urn)(?: the name)?(?: from)?|from|says?|said|wrote|written|typed|put) |^)'+name+'(?=[.,;!]?$|[,;] | (?:to|with|by|into|for|but|instead|and|should|must|has|needs|is|was)(?!\\p{L})| ?(?:->|=>|→))'
/** "Change Page to Noa" next to "Dear Page," is about this person. The sentence is read with a name that is nothing else. */
export function standIn(message:string,names:string[]):{name:string,stand:string,text:string}|undefined{
  for(const name of names){
    const stand=/[א-ת]/u.test(name)?'זלדה':'Zelda'
    if(message.includes(stand)||message.split(new RegExp('(?<!\\p{L})'+name+'(?!\\p{L})','u')).length>2)continue
    // "Change March to April" is about the month, "change the name from March to April" is not.
    if((calendar.test(name)||name==='שני')&&(!/(?<!\p{L})(?:names?|ה?שם)(?!\p{L})/iu.test(message)&&name!=='שני'||/(?<!\p{L})(?:[ובלמ]?ה?יום|[ובלמ]{0,2}(?:ראשון|שלישי|רביעי|חמישי|שישי|שבת))(?!\p{L})/u.test(message)))continue
    const text=message.replace(new RegExp(oldName(name),'u'),stand)
    if(text!==message)return {name,stand,text}
  }
}
