import {commonForms} from './hebrewForms.ts'

export type Operation=
  | {kind:'rotate',degrees:90|180|270}
  | {kind:'mirror',vertical:boolean}
  | {kind:'gray'}
  | {kind:'resize',width?:number,height?:number,percent?:number}
  | {kind:'crop',width:number,height:number,x?:number,y?:number,ratio:boolean}

// Parse the entire user command. A trailing instruction that is ambiguous
// or unsupported must never result in saving a partly edited image.
const intent=/^(?:(?:rotate|turn|flip|mirror|crop|center crop|centre crop|resize|scale|gr[ae]yscale|desaturate|edit|retouch|brighten|darken|blur|sharpen|recolou?r)\b|(?:make|convert|change|apply|remove|replace) .*(?:gr[ae]yscale|black and white|monochrome|background|brighter|darker|[0-9]x[0-9])|(?:ל?סובב|תסובב|ת?הפוך|להפוך|ת?חתוך|לחתוך|ת?גזור|לגזור|ת?שקף|ת?הקטן|תקטין|תגדיל|הגדל|לשנות את גודל|ת?שנה (?:את )?ה?גודל|ת?ערוך|טשטש|תטשטש|הסר את הרקע|תסיר את הרקע)(?: |$)|(?:המר|תמיר|צור|תיצור|עשה|תעשה|שנה|תשנה) .*(?:אפור|שחור|מראה|[0-9]x[0-9]))/iu
const unrelated=/\b(?:code|css|canvas|function|app|editor|program|files?|script|terminal|permissions?|password|key|repository|table|data|video|documents?|text|captions?|turn out|turn on|turn off)\b|(?:^| )(?:קוד|סקריפט|אפליקציה|מסמך|טבלה|סרטון|סיסמה|טקסט)(?: |$)/iu
const object=/(?:^| )(?:(?:(?:the |this |my |an? )?(?:attached |uploaded |original )?(?:image|photo|picture|photograph)|it|this)|(?:לי )?(?:את )?(?:(?:ה?תמונה|ה?צילום)(?: הזאת| הזו| המצורפת| המצורף| שלי)?|אות[הו]|זה))(?= |$)/giu

function parseOperation(raw:string):Operation|undefined{
  let q=raw.trim().replace(/^(?:then |and then |ואז |ואחר כך |ו(?=[א-ת]))/u,'')
    .replace(/שחור[ -](?:ו)?לבן/gu,'גווני אפור')
  if(/^(?:צור|תיצור|עשה|תעשה) (?:לי )?תמונת מראה$/u.test(q))return {kind:'mirror',vertical:false}
  q=q.replace(object,' ').replace(/\s+/gu,' ').trim().replace(/^((?:ת|ל)?(?:סובב|חתוך|גזור|הפוך)) לי /u,'$1 ')
  if(/^(?:(?:convert|change|make|apply|turn)(?: to| into)? )?(?:gr[ae]yscale|monochrome|desaturate)$/u.test(q)||
    /^(?:תהפוך|הפוך|להפוך|שנה|תשנה|המר|תמיר|עשה|תעשה) (?:ל|ב)?(?:גווני אפור|אפור)$/u.test(q))
    return {kind:'gray'}
  if(/^(?:(?:flip|mirror)(?: horizontally| horizontal| left to right)?|(?:ת?הפוך|להפוך|ת?שקף) (?:אופקי(?:ת)?|לרוחב|בציר האופקי|לתמונת מראה))$/u.test(q)){
    if(q==='flip')return
    return {kind:'mirror',vertical:false}
  }
  if(/^(?:(?:flip|mirror) (?:vertically|vertical|top to bottom)|(?:ת?הפוך|להפוך|ת?שקף) (?:אנכי(?:ת)?|לאורך|בציר האנכי))$/u.test(q))
    return {kind:'mirror',vertical:true}
  const rotate=q.match(/^(?:rotate|turn|ת?סובב|לסובב)(?: (?:by |ב[- ]?)?(90|180|270)(?: ?(?:degrees?|°|מעלות))?)?(?: (?:to the )?(clockwise|counter[ -]?clockwise|anti[ -]?clockwise|left|right|cw|ccw|שמאלה|ימינה|עם כיוון השעון|נגד כיוון השעון))?$/u)
  if(rotate&&(rotate[1]||rotate[2])){
    const deg=Number(rotate[1]||90)
    const reverse=/^(?:counter|anti|left|ccw|שמאלה|נגד)/u.test(rotate[2]??'')
    return {kind:'rotate',degrees:(reverse?360-deg:deg) as 90|180|270}
  }
  if(/^(?:turn|rotate|flip) upside down$/u.test(q))return {kind:'rotate',degrees:180}
  const resize=q.match(/^(?:resize|scale|make|תקטין|הקטן|הגדל|תגדיל|ת?שנה (?:את )?ה?גודל|לשנות את גודל)(?: (?:to |ל[- ]?)?)?(.+)$/u)
  if(resize){
    const value=resize[1]
    const exact=value.match(/^(\d{1,5})x(\d{1,5})(?: ?(?:px|pixels|פיקסלים))?$/u)
    if(exact)return {kind:'resize',width:Number(exact[1]),height:Number(exact[2])}
    const percent=value.match(/^(\d{1,3})%$/u)
    if(percent)return {kind:'resize',percent:Number(percent[1])}
    const side=value.match(/^(\d{1,5})(?: ?(?:px|pixels|פיקסלים))? (wide|tall|high|רוחב|גובה)$/u)
    if(side)return {kind:'resize',...(/wide|רוחב/u.test(side[2])?{width:Number(side[1])}:{height:Number(side[1])})}
  }
  const crop=q.match(/^(?:crop|cent(?:er|re) crop|ת?חתוך|לחתוך|ת?גזור|לגזור) (?:to |into |ל[- ]?)?(?:a |the )?(?:cent(?:er|re)(?:ed)? )?(.+)$/u)
  if(crop){
    if(/^(?:square|ריבוע)(?: במרכז)?$/u.test(crop[1]))return {kind:'crop',width:1,height:1,ratio:true}
    const size=crop[1].match(/^(\d{1,5})(x|:)(\d{1,5})(?: ?(?:px|pixels|פיקסלים))?(?: (?:from|at|מ) ?(?:x=)?(\d{1,5})[, ]+ *(?:y=)?(\d{1,5}))?$/u)
    if(size&&!(size[2]===':'&&size[4]))return {kind:'crop',width:Number(size[1]),height:Number(size[3]),
      ratio:size[2]===':',...(size[4]?{x:Number(size[4]),y:Number(size[5])}:{})}
  }
}

export function editRequest(text:string):Operation[]|undefined{
  if(!text||text.length>900)return
  const q=commonForms(text.normalize('NFKC').toLowerCase().replace(/[־–—]/gu,'-').replace(/\s+/gu,' ').trim())
    .replace(/^(?:(?:please|kindly|can you|could you|would you|now|also|אנא|בבקשה|אפשר|תוכל|תוכלי|האם תוכל|אתה יכול|עכשיו)[ ,]+)*/u,'')
    .replace(/(?:[, ]+(?:please|thanks|תודה|בבקשה))?[!?. ]*$/u,'')
    .replace(/(\d)\s*[×x]\s*(?=\d)/gu,'$1x')
    .replace(/,\s+(?=(?:y=)?\d)/gu,',')
    .replace(/black (?:&|and) white|black-and-white/gu,'grayscale')
  if(unrelated.test(q)||!intent.test(q))return
  const parts=q.split(/ *, *(?!\d|y=)| *(?:;|\band then\b|\band\b|\bthen\b| ואז | ו(?=(?:ת|ה|ס|ג|ח|ש|ל)[א-ת])) */u)
  const steps=parts.filter(Boolean).map(parseOperation)
  return steps.length&&steps.length<=5&&steps.every(step=>!!step)?steps as Operation[]:[]
}
