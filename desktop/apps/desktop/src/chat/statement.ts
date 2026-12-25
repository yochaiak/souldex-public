import {valuesIn} from './factValues'
import {firstName} from './firstNames'
import {hebrewText,isPerson} from './personName'

// "My phone is not 0507654321", "the date was March 5" and "my old address is 12
// Garden Street" look like the sentence with a new value, and none of them names it.
// This gives the same sentence with "is" and says what was wrong with it.

/** `denied`: this is not, or no longer, the right value. `past`: it was so once. `news`: "We are not open on June 21" says nothing about the date in the document. */
export type Told={text:string,denied?:true,past?:true,news?:true}

// "The date is not right" says something about the document and has no value.
const judged="(?:(?:quite|entirely|really|exactly) )?(?:right|correct|valid|up to date|true|accurate|ok|okay|good|enough|sure|clear|needed|necessary|important|there|here|included|mentioned|finished|ready|the (?:right|correct|new|only))(?!\\p{L})"
const value='((?:(?![,;:!?]\\s| (?:but|rather|instead|and) )[^\\n])+?)',adverbs='(?: (?:definitely|certainly|surely|clearly|really|actually|currently|simply|just|probably|obviously|absolutely|at all))*'
const not=new RegExp('^([^,;:\\n]{2,60}?)(?:'+adverbs+" (?:is|are|was|were)"+adverbs+" (?:not|never|no longer|no more|by no means|hardly|barely|almost|nearly)|'s"+adverbs+" (?:not|no longer)|"+adverbs+" (?:is|are|was|were)n'?t|"+adverbs+" (?:has|have|had) (?:never|not) been|"+adverbs+" (?:has|have|had)n'?t been|"+
  adverbs+' (?:should|must|can|could|will|would|may|might) (?:not|never) be|'+adverbs+" (?:should|must|could|would|ca|wo)n'?t be|"+adverbs+' cannot be|'+adverbs+' (?:has |have )?(?:stopped|ceased) (?:being|to be))'+adverbs+' (?!'+judged+')'+value+'(?: any ?more| any longer| at all)?$','iu')
const wrongThat=new RegExp("^(?:it(?:'s| is) )?(?:wrong|not true|untrue|not right|not correct|false|incorrect|a mistake) that ([^,;:\\n]{2,60}? (?:is|are) )"+value+'$','iu')
const was=new RegExp("^(?:(?:before|previously|formerly|once|earlier|originally|in the past|last (?:year|month|week)),? )?([^,;:\\n]{2,60}?) (?:was|were|had been|used to be)(?: (?:once|originally|formerly|previously|before|first|always))* (?!"+judged+"|\\p{L}+ed (?:to|from|by|for|on|at|in)(?!\\p{L})|(?:set|put|cut|brought|written|sent|supposed|meant|going|wrong|incorrect|a (?:mistake|typo)|actually|really|born|there|only|just|about)(?!\\p{L}))"+value+'(?: (?:before|earlier|until|till|when|while|last (?:year|month|week)|once|in the past|back then|originally|at first)(?!\\p{L}).*)?$','iu')
const old=/^((?:my|our|the|her|his|their) )(?:old|previous|former|earlier|last year's) ([^,;:\n]{2,40}?) (?:is|was|are|were|used to be|had been) (.+)$/iu

const word="[א-ת][א-ת\"'״׳-]*",subject="((?:ש?ה"+word+"|שמי|שמ[הו]|(?:שם|מספר|כתובת|תאריך|שעת|יום|מחיר|דמי|שכר|מקום) ?)(?: ?"+word+'){0,4}?)'
const hebrewJudged='(?:נכון|נכונה|נכונים|מעודכן|מעודכנת|עדכני|עדכנית|מדויק|מדויקת|רלוונטי|רלוונטית|בתוקף|תקף|תקפה|טוב|טובה|בסדר|ברור|ברורה|חשוב|חשובה|כאן|פה|מופיע|מופיעה|כתוב|כתובה|השתנה|השתנתה|צריך|צריכה|אמור|אמורה|שגוי|שגויה|טעות|קוראים|נקרא|נקראת|לא)(?![א-ת])'
const hebrewValue='((?:(?![,;:!?]\\s| (?:אלא|אבל|במקום|וגם) )[^\\n])+?)',hebrewAdverbs='(?: (?:כבר|בטח|ממש|פשוט|בכלל|עדיין|בוודאי|בהחלט|דווקא|בעצם|כנראה|באמת))*',being='(?:היה|הייתה|היתה|היו)',once='(?:פעם|בעבר|קודם|במקור|לפני כן|תמיד)'
const hebrewNot=new RegExp('^(?:לא, )?'+subject+'(?: (?:הוא|היא|הם|הן|זה|זו))?'+hebrewAdverbs+'(?: (?:אף פעם|מעולם|לעולם|בשום אופן|בשום פנים))? (?:(?:לא|אינו|אינה|איננו|איננה|אינם|אינן)'+hebrewAdverbs+'(?: (?:היה|הייתה|היתה|היו|יהיה|תהיה|נשאר|נשארה|(?:צריך|צריכה|אמור|אמורה|יכול|יכולה) להיות))?|(?:חדל|חדלה|הפסיק|הפסיקה) להיות|כמעט)'+hebrewAdverbs+' (?!'+hebrewJudged+')'+hebrewValue+'(?: יותר| בכלל)?$','u')
const hebrewWas=new RegExp('^(?:(?:'+once+'|בשנה שעברה|בחודש שעבר|בשבוע שעבר),? )?'+subject+'(?: (?:הוא|היא))?(?: '+once+')* '+being+'(?: '+once+')* (?!'+hebrewJudged+')'+hebrewValue+'(?: (?:'+once+'|עד (?=[א-ת])|כש[א-ת]|לפני|בשנה שעברה|בחודש שעבר).*)?$','u')
const hebrewOld=new RegExp('^((?:ה'+word+'|שמ[יהו]|(?:מספר|כתובת) ה?'+word+')(?: של(?:י|נו|ה|ו|הם))?) ה(?:ישן|ישנה|קודם|קודמת)((?: של(?:י|נו|ה|ו|הם))?)(?: (?:הוא|היא|זה|'+being+'))? (.+)$','u')
/** "הדס כהן לא דנה לוי" names two people, "May 5 is not May 6" two dates, and "הוא היה בבית" is about somebody. */
const named=(subject:string)=>subject.split(/\s+/u).some(item=>firstName(item)==='name')||valuesIn(subject).length>0||/^ש?ה(?:וא|יא|ם|ן)(?![א-ת])/u.test(subject)

export function statement(text:string):Told|undefined{
  if(text.length>200||/["?]\s*$/u.test(text)&&/\?/u.test(text))return
  if(hebrewText(text)){
    const denied=text.match(hebrewNot),past=denied?undefined:text.match(hebrewWas),former=denied||past?undefined:text.match(hebrewOld)
    if(denied&&!named(denied[1]))return {text:joined(denied[1],denied[2]),denied:true}
    if(past&&!named(past[1]))return {text:joined(past[1],past[2]),past:true}
    return former?{text:joined(former[1]+former[2],former[3]),denied:true}:undefined
  }
  const wrong=text.match(wrongThat)
  if(wrong)return {text:wrong[1]+wrong[2],denied:true}
  const former=text.match(old)
  if(former&&!/(?<!\p{L})(?:new|now|right|correct)(?!\p{L})/iu.test(text))return {text:former[1]+former[2]+' is '+former[3],denied:true}
  const denied=text.match(not)
  if(denied&&!named(denied[1]))return {text:denied[1]+' is '+denied[2],denied:true,...(/^(?:i|we|they|he|she|you|there)$/iu.test(denied[1])&&!isPerson(denied[2].split(/\s+/u))?{news:true}:{})}
  const past=text.match(was)
  // "It was actually on Cedar Street" corrects the document.
  return past&&!named(past[1])&&!/^(?:it|that|this|there|he|she|they|we|i)$/iu.test(past[1])?{text:past[1]+' is '+past[2],past:true}:undefined
}
/** "שמי" and "השם שלי" stand in front of a name without a verb. */
const joined=(subject:string,said:string)=>subject+(/^שמ[יהו]$/u.test(subject)?' ':' הוא ')+said
