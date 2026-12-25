import {withoutNotes} from './factualReliability.ts'
import {signedName} from './textCheck.ts'
import type {Message} from './kinds'

// Said to the local model when it writes a text in the user's name.
export const finishedTextRule=' The user asks for a text of their own that they will copy and send. Reply with the finished text only, in one version. Write no introduction, no comment, no tip, no offer, no alternatives and no divider lines around it. Write from the user’s point of view to the reader they name. Use the names, dates, times, amounts, phone numbers and other facts exactly as the user gave them. Never add such a fact yourself. If something is missing, leave it out instead of guessing or writing a placeholder in brackets. When the user asks for a change, return the complete changed text.'

/** The same for a letter that becomes a file. */
export const ownDocumentRule=' The user sends this document in their own name. Write it from their point of view to the reader they name. Never add a date, amount, phone number or name that they did not give. Leave out what is missing instead of writing a placeholder in brackets.'

/** A new text does not see the letter before it, but the person has the same name. */
export const nameRule=(messages:Message[])=>{const name=signedName(messages);return name?` The user’s name is ${name}. Use it only where the text needs a signature.`:''}

// "אשקה לה את העציצים", I will water her plants, is "I will kiss her" for the small model. It refused to write that.
const watering=/(?<![א-ת])[ושכ]{0,2}[אנ]שקה(?![א-ת])/u,plants=/עציצ|צמח|גינ|פרח|דשא|ערוג|שתיל|(?<![א-ת])[והבל]{0,2}עצים(?![א-ת])/u
export const wordRule=(messages:Message[])=>messages.some(m=>m.role==='user'&&watering.test(m.content)&&plants.test(m.content))?' להשקות (אשקה, תשקי, השקיתי) = to water plants.':''

// A small model still talks around the text sometimes: "Sure, here is your
// message:", a line, the text, another line and "Let me know if you'd like a
// more formal version." Only what clearly speaks about the text is removed.
const divider=/^\s*(?:-{3,}|\*{3,}|_{3,}|={3,}|—{2,})\s*$/u
const opener=/^(?:(?:sure|of course|certainly|absolutely|great|okay|ok|no problem|(?:i(?:['’]d| would) be |i['’]m )?happy to help)\b[!.,]?\s*(?=$|here|below|this|i )|(?:here(?:'s| is| are)|below is|this is) (?:the|a|an|your|my|some|one|how|what)\b|(?:כמובן|בשמחה|בטח|בוודאי|בודאי|בהחלט|בסדר|אין בעיה|מעולה)[!.,]?\s*(?=$|הנה|להלן|זה|זו|אני)|(?:(?:אני )?(?:אשמח|שמחה?) לעזור|תודה על הבקשה|אוקיי?)[!.,]? (?=(?:הנה|להלן) [^\n]{0,60}(?:גרס|נוסח|ניסוח|טקסט|טיוט|הודעה|מכתב|מייל|הזמנה|ברכה|מודעה|נאום|תזכורת|פתק|שלט|פוסט)(?![^\n]*(?<![א-ת])(?:שלי|שלנו)(?![א-ת]))[^\n]*:$)|(?:הנה|להלן|מצורף|מצורפת|זהו|זוהי) )/iu
const label=/^(?:(?:(?:the|your|my) (?:updated |revised |final |finished |short |new )*|(?:updated |revised |final |finished |shortened )+)(?:message|letter|e-?mail|text|invitation|note|card|speech|toast|notice|sign|ad|reminder|list|post|draft|version|reply)(?: (?:to|for) [^\n:]{1,60})?|(?:message|text|draft|version|final version|updated version)|ה(?:הודעה|מכתב|מייל|ברכה|הזמנה|מודעה|נאום|תזכורת|רשימה|נוסח|טקסט|פתק|שלט|פוסט|גרסה)(?: (?:שלך|שלכם|ה\p{L}+))?(?: ל[^\n:]{1,60})?(?:,? יכולה? להיות כך)?|ה(?:שורה|משפט|תשובה)|(?:נוסח|גרסה) (?:מעודכנת?|קצרה?|סופית?|חדשה?|מוצעת?)|(?:הכנת|הצגת|הצגתי|כתיבת) (?:ה?מודעה|ה?הודעה|ה?מכתב|ה?הזמנה|ה?ברכה|ה?תזכורת|ה?רשימה|ה?נאום)[^\n:]{0,60}):$/iu
const aboutText=/\b(?:version|draft|message|letter|e-?mail|text|invitation|note|card|speech|toast|notice|sign|ad|advert|reminder|list|post|reply|wording|change|updated)\b|גרס|נוסח|ניסוח|הודעה|מכתב|מייל|הזמנה|ברכה|מודעה|נאום|תזכורת|רשימ|פתק|שלט|פוסט|טקסט|הצעה|אפשרויות|דוגמה|שינוי|מעודכ/iu
// An offer to the user, not the friendly last sentence of a letter.
const offers=/^[\s*_]*(?:(?:please )?let me know if|if you(?:'d| would)? (?:like|want|need|prefer)|would you like|do you want|want me to|i can also|i'd be happy to|feel free to|just (?:say|tell me)|אם (?:תרצה|תרצי|תרצו|אתה רוצה|את רוצה|אתם רוצים|יש לך רצון|צריך|יש צורך)|(?:האם )?(?:תרצה|תרצי|תרצו|אתה רוצה|את רוצה|רוצה) (?:ש|גם|לשנות|להוסיף)|אשמח (?:גם )?(?:להתאים|לשנות|לערוך|לקצר)|אני יכול(?:ה)? (?:גם )?(?:להתאים|להכין|לסייע|לעזור|להפוך)|אוכל (?:גם )?(?:להתאים|להכין|לסייע|לעזור|להפוך))/iu
const aboutWork=/\b(?:version|tone|formal|casual|shorter|longer|adjust|tailor\w*|personali[sz]e|customi[sz]e|edit|format|printable|rewrite|tweak|translate|word document|pdf|draft|placeholder|wording|include any|add anything|change anything|different style)\b|גרס|נוסח|ניסוח|סגנון|טון|רשמי|להתאים|מותאמ|לקצר|לערוך|פורמט|PDF|קובץ|מסמך|לתרגם|להפוך את|לשנות|תגיד|להכניס את/iu
const remark=/^[\s*_(]*(?:note|tip|p\.?s\.? for you|הערה|טיפ(?: קטן)?|שימו לב|לתשומת לבך)\s*:?.{0,240}(?:replace|bracket|placeholder|fill in|before sending|sending|personal|להחליף|סוגריים|למלא|לפני השליחה|לפני שליחה|להוסיף|מומלץ|כדאי)/iu
const wrapped=/^["“”„]([\s\S]+)["”“]$/u
// "שימו לב: כדאי להביא כובע ומים" belongs to the message when the person asked for it. Half of its words then
// stand in the request, apart from those that every such line has and those about the text itself.
const usual=/(?<!\p{L})(?:note|tip|please|let|know|if|you|your|you'd|would|like|want|need|prefer|this|that|them|they|the|and|for|with|can|could|also|just|say|tell|free|feel|happy|before|send(?:ing)?|make|shorter|longer|short|long|personal|replace|fill|change|יש|שימו|לתשומת|לבך|הערה|טיפ|קטן|חשוב|כדאי|מומלץ|תרצ[הי]|תרצו|רוצה|רוצים|צריך|צורך|אשמח|יכולה?|אוכל|האם|לפני|ה?שליחה|להוסיף|להחליף|למלא|לשנות|לקצר|גם|את|אם|לי)(?!\p{L})/giu
const formsOf=(text:string)=>(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[]).map(word=>/[א-ת]/u.test(word)?[0,1,2,3].filter(n=>word.length-n>2&&/^[ושהבלכמ]*$/u.test(word.slice(0,n))).map(n=>word.slice(n)):[word.slice(0,5)])
function givenLine(line:string,given:string){
  const said=new Set(formsOf(given).flat()),own=formsOf(line.replace(new RegExp(aboutText.source,'giu'),' ').replace(usual,' '))
  return own.length>0&&own.filter(forms=>forms.some(form=>said.has(form))).length*2>=own.length
}

// The app says at the end of an answer that it was cut short.
const cutShort=/\n\n((?:The local model began to repeat itself|Response reached its generation limit|המודל המקומי התחיל לחזור על עצמו|התשובה הגיעה למגבלת האורך)[^\n]*)$/u
export function separateNote(answer:string){
  const cut=cutShort.exec(answer)
  return cut?{text:answer.slice(0,cut.index),note:cut[1]}:{text:answer,note:undefined}
}

// After "The document is ready." for a letter, the model says the same of a message and does not write it.
const announcement=/^(?:(?:done|finished|all set)\b[!., ]*)?(?:(?:the|your|a) )?(?:[\p{L}-]+ ){0,2}(?:message|letter|text|invitation|note|card|speech|toast|notice|sign|ad|reminder|list|post|e-?mail|reply|greeting|document|draft|version)\b.{0,60}\b(?:is|are|has been|have been|was)\b.{0,20}\b(?:ready|done|finished|completed?|written|updated|shortened|changed|saved|sent)\b|^(?:(?:סיימתי|בוצע|מוכן|מוכנה)[!., ]*)?ה(?:הודעה|מכתב|טקסט|הזמנה|פתק|כרטיס|ברכה|נאום|מודעה|שלט|תזכורת|רשימה|פוסט|מייל|תשובה|מסמך|נוסח|גרסה|טיוטה)(?!\p{L}).{0,60}(?:מוכן|מוכנה|נכתבה?|עודכנה?|קוצרה?|נשמרה?|נשלחה?)(?!\p{L})|^(?:כתבתי|עדכנתי|קיצרתי|שיניתי|הכנתי|הוספתי) (?:את|לך) /iu
/** The answer only says that the text is ready. A request can also be about something that is ready. */
export const onlyAnnounces=(text:string,request:string)=>text.length<=160&&!text.includes('\n')&&announcement.test(text.replace(/[*_]+/gu,''))&&
  !/\b(?:ready|done|finish(?:ed)?|completed?|written|updated|changed|shortened|saved|sent)\b|מוכנ|מוכן|נשלח|נשמר|סיימ|נכתב|עודכנ|עדכנ|קוצר|הושלמ/iu.test(request)

/** The text itself, without the talk around it. A note at the end of a document can belong to it.
 * `given` is what the person wrote. */
export function finishedText(draft:string,document=false,given=''){
  const lines=withoutNotes(draft).text.trim().split('\n')
  const paragraph=(from:number)=>{let end=from;while(end<lines.length&&lines[end].trim()&&!divider.test(lines[end]))end++;return end}
  // At the start.
  for(let round=0;round<3;round++){
    while(lines.length&&(!lines[0].trim()||divider.test(lines[0])))lines.shift()
    const end=paragraph(0),first=lines.slice(0,end).join(' ').replace(/[*_#]+/gu,'').trim(),line=(lines[0]??'').replace(/[*_#]+/gu,'').trim()
    if(end>=lines.length&&!label.test(line)&&!(opener.test(line)&&/:$/u.test(line)&&lines.length>1))break
    if(label.test(line)||line.length<=320&&/:$/u.test(line)&&end===1&&divider.test(lines.slice(1).find(x=>x.trim())??'')||opener.test(line)&&/:$/u.test(line)&&line.length<=320&&aboutText.test(line))lines.shift()
    else if(first.length<=320&&opener.test(first)&&(/:$/u.test(first)||divider.test(lines[end]??'')||/^(?:sure|of course|certainly|absolutely|כמובן|בשמחה|בטח|בוודאי|בודאי|בהחלט)[!.]?$/iu.test(first)||aboutText.test(first)&&/^\S+[!.,]? ?(?:here|below|הנה|להלן)|^(?:here|below|הנה|להלן)/iu.test(first)))lines.splice(0,end)
    else break
  }
  // At the end.
  for(let round=0;round<4;round++){
    while(lines.length&&(!lines.at(-1)!.trim()||divider.test(lines.at(-1)!)))lines.pop()
    let start=lines.length-1
    while(start>0&&lines[start-1].trim()&&!divider.test(lines[start-1]))start--
    const last=lines.at(-1)?.trim()??'',after=divider.test(lines.slice(0,start).filter(line=>line.trim()).at(-1)??'')
    if(lines.length<2)break
    const noted=(text:string)=>!document&&remark.test(text)&&!givenLine(text,given)
    if(offers.test(last)&&aboutWork.test(last)&&!givenLine(last,given)||noted(last)){lines.pop();continue}
    const whole=lines.slice(start).join(' ').trim()
    if(start>0&&whole.length<=500&&after&&(offers.test(whole)||noted(whole)||/^(?:ההקשר|הברכה|ההודעה|המכתב|הטקסט|הרשימה|the (?:message|text|letter|speech|card)) /iu.test(whole))){lines.splice(start);continue}
    break
  }
  let text=lines.join('\n').trim()
  const quoted=wrapped.exec(text)
  if(quoted&&!/["“”„]/u.test(quoted[1].replace(/(?<=[א-ת])"(?=[א-ת])/gu,'')))text=quoted[1].trim()
  const fenced=/^```[a-z]*\n([\s\S]+?)\n```$/u.exec(text)
  if(fenced)text=fenced[1].trim()
  // Never lose the text because of its first or last line.
  return text.length>=12?text:withoutNotes(draft).text.trim()
}

/** The same below the title of a document. What the earlier version already had stays. */
export function finishedDocument(text:string,earlier='',given=''){
  if(earlier&&finishedText(earlier,true,given)!==earlier.trim())return text
  const heading=/^\s*#\s+([^\n]*)\n+/u.exec(text),bare=(line:string)=>line.replace(/[*_#]+/gu,'').trim()
  const body=finishedText(text.slice(heading?.[0].length??0),true,given),first=body.split('\n')[0]
  // "**Cancellation**" once more below the title "Cancellation".
  const twice=heading&&/[*_#]/u.test(first)&&bare(first)===bare(heading[1])&&body.length>first.length+12
  return (heading?.[0]??'')+(twice?body.slice(first.length).trim():body)
}
