import {correction} from './correction'
import {readCorrections} from './correctionRequest'
import {discountIn,withDiscount} from './discount'
import {valuesIn} from './factValues'
import type {Conversation,Message} from './kinds'
import {documentChange,requestWords} from './requestWords'

// "Write a message to Ruth", "Text my sister that …", "תכתבי הודעה לרות"
const writes=/^(?:(?:please|now|also|and|then|ok|okay|great|thanks|(?:can|could|will|would) you|help me)[,:]? )*(?:write|draft|compose|text|message|reply|respond|translate|phrase)(?!\p{L})|^(?:(?:עכשיו|גם|בבקשה|אוקיי|מעולה|תודה|תוכלי?|אפשר)[,:]? )*ו?(?:ת?כתו?ב[יו]?|לכתוב|ת?נסח[יו]?|לנסח|ת?תרג[םמ][יו]?|לתרגם|ת?שלח[יו]?|לשלוח|ת?ענ[היו]|לענות)(?![א-ת])/iu
// Such a text is for somebody, so a new fact can belong into it.
const sends=/(?<!\p{L})(?:messages?|text|sms|e-?mails?|mail|notes?|reply|invitations?|posts?|whatsapp|cards?|wish(?:es)?|toasts?|speech|letters?)(?!\p{L})|הודעה|מייל|תשובה|הזמנה|פוסט|פתק|ברכה|כרטיס|נאום|וואטסאפ|ווטסאפ|מכתב/iu
const greets=/^[\s>*_]*(?:(?:dear|hi|hello|hey|good (?:morning|evening|afternoon)|to whom)(?!\p{L})|(?:שלום|היי|הי|לכבוד|בוקר טוב|ערב טוב)(?![א-ת]))|(?:היקר|היקרה|היקרים|היקרות|יקרים|יקרה|יקר),?\s*$|\[[^\]\n]+\]|(?<!\p{L})regards(?!\p{L})|(?<![א-ת])בברכה(?![א-ת])/imu
export const namesDocument=/(?<!\p{L})(?:letter|document|file|report|page|pdf|word)(?!\p{L})|מכתב|מסמך|קובץ|דו"?ח/iu
const adds=/^(?:please,? )?(?:add|include|append|insert|mention|put|write)(?!\p{L})|^(?:בבקשה,? )?(?:תוסיפי?|תוסיף|הוסף|הוסיפי|להוסיף|תצרפי?|תצרף|תציין|תצייני|ציין|צייני|ת?כתוב|ת?כתבי)(?![א-ת])/iu
// What the program itself says about the document
const ownReply=/^(?:I did not change anything|I haven’t changed the document|Restored version \d|(?:Good\. )?The document stays as it is|לא שיניתי (?:כלום|את המסמך)|חזרתי לגרסה \d|(?:מצוין\. )?המסמך נשאר כמו שהוא)/u

const wordsOf=(text:string)=>text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]
/** A shorter or friendlier message is still the same message. */
const mostly=(text:string,other:string)=>{const words=wordsOf(text),there=new Set(wordsOf(other));return words.filter(word=>there.has(word)).length>words.length*.6}
/** The text that the chat wrote after the last document: a message, a list or a translation. `now` is false when something else was said since.
 * `cited` means that its sources stand below it. */
function written(messages:Message[]):{body:string,now:boolean,cited:boolean,request:string}|undefined{
  const last=messages.at(-2)
  if(last?.role!=='assistant'||last.writing||ownReply.test(last.content))return
  for(let i=messages.length-2;i>0&&!messages[i].writing;i--){
    const answer=messages[i],request=messages[i-1]
    if(answer.role!=='assistant'||answer.state!=='done'||request.role!=='user'||ownReply.test(answer.content)||!requestWords(request.content)?.text&&!writes.test(request.content.trim()))continue
    if(!wordsOf(answer.content).length)return
    const same=mostly(answer.content,last.content)
    return {body:same?last.content:answer.content,now:same,cited:!!(last.sources?.length||last.web?.length),request:request.content}
  }
}
const corrects=(request:string)=>!!readCorrections(request,()=>undefined)||/(?<!\p{L})discount(?!\p{L})|הנחה/iu.test(request)
/** Where the text in the chat stands as it was before its last change. Undefined when a document changed after that, or nothing did. */
export function earlierText(messages:Message[],end:number):number|undefined{
  for(let i=end;i>1;i--){
    const answer=messages[i],request=messages[i-1]
    if(answer.role!=='assistant'||answer.state!=='done'||request.role!=='user')continue
    if(answer.writing||answer.version||answer.undo)return
    const before=ownReply.test(answer.content)?undefined:written(messages.slice(0,i))
    if(before?.now&&(documentChange(request.content)||corrects(request.content)&&!requestWords(request.content)?.text))return i-2
    // A text that was brought back counts from where it stood first.
    const first=messages.findIndex(message=>message.role==='assistant'&&message.content===answer.content)
    if(first<i)i=first+1
    else if(before?.now&&(mostly(before.body,answer.content)||mostly(answer.content,before.body)))return i-2
  }
}
/** After a text in the chat: is the message about this text, and not about the older letter next to the chat?
 * `fixed` is the corrected text when the program can write it. Without an answer the letter is meant, or the model is asked when there is none. */
export function meantInChat(c:Conversation,request:string,letter?:{title:string,body:string}):{fixed?:string}|undefined{
  const text=letter&&namesDocument.test(request)?undefined:written(c.messages)
  if(!text)return
  const above={title:'',body:text.body},said=c.messages.slice(0,-1).filter(message=>message.role==='user').map(message=>message.content)
  const discount=discountIn(request,above),found=correction(request,above,false,undefined,said),made=found??(discount&&withDiscount(above,discount,false))
  // The answer is the text alone, so there is no place to say that the total is as before. The model writes it again.
  const fixed=made?.open||text.cited?undefined:made?.doc?.body
  // Without a letter only a text for somebody. The other numbers of a recipe or a plan can depend on the one that changes.
  if(!letter)return fixed&&text.now&&(discount||sends.test(text.request)||greets.test(text.body))&&!/^\s*```/mu.test(text.body)?{fixed}:undefined
  if(fixed)return text.now?{fixed}:{}
  // "It is for Noa Cohen, not Dana Levi." and only the letter names Dana Levi
  if(correction(request,letter,false,undefined,said)?.pairs?.some(pair=>pair.was.length>2&&request.includes(pair.was)&&!text.body.includes(pair.was)))return
  const values=valuesIn(text.body)
  if(discount&&!values.some(value=>value.type==='money'))return
  // "Change the date to May 3." after a packing list. A new fact ("My new phone is …") never changes the letter here.
  const nothing=found?/because there is no /u.test(found.content):!values.length&&!greets.test(text.body)&&!sends.test(text.request)
  return nothing&&documentChange(request)&&!adds.test(request)?undefined:{}
}
/** Such a message is answered in the chat when the program cannot do it alone. */
export const correctsChatText=(c:Conversation,request:string,letter:{title:string,body:string})=>
  corrects(request)&&!!meantInChat(c,request,letter)
