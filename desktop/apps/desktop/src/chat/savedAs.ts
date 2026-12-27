import {commonForms} from './hebrewForms.ts'
import {asksOwnText} from './ownText.ts'
import {onlyPraise} from './requestWords.ts'
import type {Message,Writing} from './kinds'

// "Save the letter as a PDF." The letter is there already, so the program makes the file. Asked for it, the larger local
// model answered "I do not have the capability to generate PDFs", and the PDF held this sentence instead of the letter.
const kinds:[string,string][]=[
  ['letter','מכתב'],['message|e-?mail|mail','הודעה|מייל|אימייל|דוא"ל'],['invitation|invite','הזמנה'],['notice|announcement|sign|flyer|poster','מודעה|שלט|עלון|פוסטר'],
  ['speech|toast|eulogy','נאום|ברכה|הספד'],['list|checklist','רשימה'],['article|essay|post','מאמר|כתבה|חיבור|פוסט'],['report|summary','דוח|דו"ח|סיכום'],['story|poem','סיפור|שיר'],
  ['application|complaint|request|objection|appeal','בקשה|תלונה|ערעור|התנגדות|פנייה'],['contract|agreement','חוזה|הסכם'],['offer|quote','הצעה|הצעת מחיר'],['resume|cv','קורות חיים'],
  ['plan|schedule|agenda','תוכנית|תכנית|לוח זמנים|סדר יום'],['recipe|instructions|guide','מתכון|הוראות|מדריך'],['card','כרטיס'],['review|reference','ביקורת|המלצה'],
]
const english=kinds.map(([word])=>word).join('|'),hebrew=kinds.map(([,word])=>word).join('|')
const file="(?:an? )?(?:editable |printable |microsoft )?(?:pdf|docx|word)(?: file| document| format| version| copy)?"
// "The first letter" and "the old letter" may be another one.
const text=`(?:the|this|that|my|our) (?:(?:new|final|finished|updated|revised|current|whole|full|complete|cover|complaint|resignation|formal|thank[- ]you) ){0,2}(?<en>${english})`
const wish="(?:(?:ok|okay|great|perfect|thanks|thank you|good|now|and|please)[,.!]? )*(?:(?:can|could|would|will) you (?:please )?|(?:can|could|may) (?:i|we) (?:please )?|(?:i|we) (?:need|want|would like)(?: you)?(?: to)? |(?:i|we)[’']d like(?: you)?(?: to)? )?(?:please )?"
const aside="(?:,? (?:please|now|too|as well|instead|for me|for us|for (?:my|our|the) (?:records?|files?|archives?|folder)|(?:so (?:that )?i can|to) (?:print|send|e-?mail|keep|sign) it))*"
const inEnglish=[new RegExp(`^${wish}(?:(?:save|export|convert|turn|make|download|get|have|give me|send me|show me) )?${text} (?:as|to|into|in) ${file}${aside}$`,'u'),
  new RegExp(`^${wish}(?:save|export|make|create|generate|produce|get|give me|send me) ${file} (?:of|from|out of|with) ${text}${aside}$`,'u')]
const named=`(?:ה(?<he>${hebrew})(?: (?:הזה|הזאת|הזו|החדש|החדשה|הסופי|הסופית|המעודכן|המעודכנת|המלא|המלאה|שלי|שלנו))?)`
const please="(?:(?:אוקיי|אוקי|מעולה|מצוין|תודה|יופי|עכשיו|בבקשה|ו)[,.!]? ?)*(?:(?:אתה )?(?:יכול|תוכל) |אפשר (?:בבקשה )?|(?:אני|אנחנו) (?:צריך|רוצה|חייב)(?:ים)? (?:ש)?|אשמח )?"
const save='(?:(?:תשמור|שמור|לשמור|תייצא|ייצא|לייצא|תמיר|המר|להמיר|תהפוך|הפוך|להפוך|תוריד|הורד|להוריד|תן|תביא|תשלח|לקבל|תעשה|תכין|הכן|להכין)(?: לי| לנו)? )?'
const pdf='(?:קובץ |מסמך |פורמט |בפורמט )?(?:של )?(?:pdf|docx|word|וורד)(?: להדפסה)?'
const also='(?:,? (?:בבקשה|עכשיו|גם|בשבילי|(?:בשביל|עבור) ה?(?:ארכיון|תיק|תיקייה)(?: שלי| שלנו)?|לארכיון(?: שלי| שלנו)?|לתיק(?: שלי)?|כדי (?:להדפיס|לשלוח|לחתום)(?: אותו| אותה)?|להדפסה))*'
const inHebrew=[new RegExp(`^${please}${save}(?:את )?${named} (?:גם )?(?:כ|ל|ב)[־-]?\\s?${pdf}${also}$`,'u'),
  new RegExp(`^${please}(?:תכין|הכן|להכין|תיצור|צור|ליצור|תעשה|לעשות|תפיק|להפיק|תן|תוציא|להוציא)(?: לי| לנו)? (?:מ|מתוך )${named} ${pdf}${also}$`,'u'),
  new RegExp(`^${please}(?:תכין|הכן|להכין|תיצור|צור|ליצור|תעשה|לעשות|תפיק|להפיק|תן|תוציא|להוציא)(?: לי| לנו)? ${pdf} (?:מ|מתוך |של )${named}${also}$`,'u')]

/** The kind of text, when the whole request only asks to save it as a file. */
export function savedKind(request:string){
  if(request.length>200)return
  const said=commonForms(request.normalize('NFKC').toLowerCase()).replace(/\s+/gu,' ').trim().replace(/[\s.!?]+$/u,'').replace(/[’‘]/gu,'’')
  for(const rule of [...inEnglish,...inHebrew]){
    const found=rule.exec(said)?.groups,word=found?.en??found?.he
    if(word)return kinds.find(([en,he])=>new RegExp(`^(?:${en}|${he})$`,'u').test(word))
  }
}

// A text that begins like a letter, whoever wrote it into the chat.
const greets=/^\s*(?:dear |to whom it|לכבוד |שלום רב|שלום ל|[א-ת' ]{2,30} היקר(?:ה|ים|ות)?(?![א-ת]))/imu

/** The open document is the text that the request names, "the letter" after "Write a letter to my landlord". */
export function savesOpenText(messages:Message[],open:Writing|undefined){
  const last=messages.at(-1)
  if(!open||last?.role!=='user'||last.attachments?.length)return false
  const kind=savedKind(last.content)
  if(!kind)return false
  const names=new RegExp(`(?<!\\p{L})(?:${kind[0]})(?!\\p{L})|(?<!\\p{L})[והבלכמ]{0,2}(?:${kind[1]})(?!\\p{L})`,'iu')
  // The first version of the open document, and what was asked for then.
  let first=open.id
  for(let m=messages.find(m=>m.writing?.id===first);m?.writing?.parent&&messages.some(x=>x.writing?.id===m!.writing!.parent);m=messages.find(x=>x.writing?.id===first))first=m.writing.parent
  const made=messages.findIndex(m=>m.writing?.id===first),asked=messages[made-1]?.content??''
  if(!names.test(asked)&&!names.test(open.title))return false
  return !anotherSince(messages,open,names)
}

/** Another text of this name came up in the chat after the open document. "The message" after a newer message is that one.
 * "The letter" after "Please correct my letter: Dear Rose, ..." or "How would the letter sound in French?" can be the one in
 * the chat, so the program does not decide. The last message is the request itself. */
export function anotherSince(messages:Message[],open:Writing,names:RegExp){
  const newest=messages.map(m=>m.writing?.id===open.id).lastIndexOf(true)
  const lines=(...parts:string[])=>parts.join('\n').split('\n').filter(line=>line.trim()).length
  return messages.some((m,i)=>i>newest&&i<messages.length-1&&!m.writing&&(greets.test(m.content)
    ||m.role==='user'&&names.test(m.content)&&!messages[i+1].writing&&!onlyPraise(m.content)&&(asksOwnText(m.content)||lines(m.content,messages[i+1].content)>2)))
}
