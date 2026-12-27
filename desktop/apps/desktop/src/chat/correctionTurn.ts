import {meantInChat} from './chatText'
import {agrees,correction,reported,type Corrected} from './correction'
import {discountIn,withDiscount} from './discount'
import type {Conversation,Message,Writing} from './kinds'
import {literalCommand} from './literalEdits'
import {declined,leavesAsIs,praised} from './noRequest'
import {usesSourceOfficePreview} from './officeSourcePreview'
import {checkText} from './textCheck'
import {besideVersion,documentVersions,exportSource,fileOrder,publish,savedOfficeRevision,saysHowToSave,selectedWriting,writeDocument} from './writingRun'

// A Word file that was edited in place keeps its own layout and pictures. The text
// that is saved with it is only an extract, so a new file from it would lose them.
const extracted=(doc:Writing)=>usesSourceOfficePreview(doc)||doc.format==='docx'&&/\\[.:@&=~+!-]/u.test(doc.body)

const kept=/^(?:I did not change anything, so that the layout|לא שיניתי כלום, כדי שהעיצוב)/u
type Hooks={known?:string[],signal:AbortSignal,phase:(text:string)=>void,ui:(en:string,he:string)=>string}
/** Answers a message that only corrects a name or a fact in the selected document, or asks how to save it as a file. */
export async function correctionTurn(c:Conversation,he:boolean,h:Hooks):Promise<{content:string,check?:string,writing?:Writing}|undefined>{
  const last=c.messages.at(-1)!,doc=selectedWriting(c)
  if(last.role!=='user'||(last.mode??'auto')!=='auto'||last.inputWriting!==undefined&&last.inputWriting!==doc?.id||
    c.project||last.attachments?.length||last.datasets?.length||savedOfficeRevision(c,last.content,[]))return
  const how=saysHowToSave(c,last.content,he)
  if(how)return {content:how}
  // "My name is Dana Cohen, and save it as a PDF." The wish for the file is no part of the name. The program does both,
  // in the text that the wish alone would save.
  const order=fileOrder(last.content),request=order?.rest??last.content,locale=he?'he':'en'
  const saves=(asks:string,...turns:Message[])=>{const messages=[...c.messages.slice(0,-1),...turns,{...last,content:asks}];return {messages,text:exportSource(messages,doc,locale,c.id)}}
  const saved=order&&saves(order.asks).text
  if(order&&!saved)return
  const inChat=(fixed?:string)=>{
    if(fixed===undefined)return
    if(order){
      const {messages,text}=saves(order.asks,{...last,content:request},{...last,id:last.id+'-text',role:'assistant',state:'done',content:fixed})
      return text&&text!==doc?writeDocument({c,messages,action:'convert',locale,signal:h.signal,phase:h.phase,ui:h.ui,known:h.known,write:()=>Promise.reject(Error('writing_unchanged'))}):undefined
    }
    const check=checkText(fixed,c.messages,h.known)
    return {content:fixed,...(check?{check}:{})}
  }
  // An offer or a message that stands only in the chat
  if(!doc)return inChat(meantInChat(c,request)?.fixed)
  const answer=c.messages.at(-2),before=c.messages.at(-3)
  const source=extracted(doc),text=source?{title:'',body:doc.body.replace(/(?<!\\)&#32;/gu,' ').replace(/(?<!\\)&#9;/gu,'\t').replace(/\\(?=[^\p{L}\p{N}\s])/gu,'')}:doc
  // After "Write a message to Ruth" the message is meant and not the older letter. The program corrects it too.
  const above=order&&saved===doc?undefined:meantInChat(c,request,text)
  if(above)return inChat(above.fixed)
  const earlier=answer?.role==='assistant'&&answer.state==='done'&&before?.role==='user'&&!before.attachments?.length&&(!answer.writing||answer.writing.id===doc.id)?
    {request:before.content,answer:answer.content,changed:!!answer.writing,before:answer.writing&&!extracted(doc)?documentVersions(c.messages,doc).find(version=>version.id===doc.parent):undefined}:undefined
  // A yes to the command that the refusal below proposes
  const proposed=source&&earlier&&!earlier.changed&&kept.test(earlier.answer)&&agrees(last.content)?earlier.answer.match(/(?:Replace|תחליף את) "[^"\n]+" (?:with |ב)"[^"\n]+"$/u)?.[0]:undefined
  if(proposed&&savedOfficeRevision(c,proposed,[]))return writeDocument({c,messages:[{...last,content:proposed}],action:'write',locale:he?'he':'en',signal:h.signal,phase:h.phase,ui:h.ui,write:()=>Promise.reject(Error('writing_unchanged'))})
  const discount=source?undefined:discountIn(request,doc)
  const result:Corrected|undefined=correction(request,text,he,earlier,c.messages.slice(0,-1).filter(message=>message.role==='user').map(message=>message.content))??reported(request,text,he)??(discount&&withDiscount(doc,discount,he))
  if(!result){
    // "I like it." and "There is no need to change the date." A small model writes a
    // new version for both.
    const good=praised(last.content,answer,doc.id)
    if(!good&&!leavesAsIs(last.content)&&!(earlier&&declined(last.content,earlier.answer)))return
    const changed=!good&&!!doc.parent&&answer?.writing?.id===doc.id
    return {content:he?(good?'מצוין. ':'')+'המסמך נשאר כמו שהוא.'+(changed?' כדי לחזור לגרסה שלפני השינוי האחרון, כתבו "בטל את השינוי האחרון".':''):
      (good?'Good. ':'')+'The document stays as it is.'+(changed?' To go back to the version before the last change, write “Undo the last change”.':'')}
  }
  // "It was 1649, not 1648." can be about the answer in the chat just before.
  if(!result.doc&&answer?.role==='assistant'&&!answer.writing&&!earlier?.answer.startsWith(he?'לא שיניתי':'I did not change')&&inAnswer(request,answer))return
  h.signal.throwIfAborted()
  if(!result.doc)return {content:result.content}
  h.phase(h.ui('Preparing the file','הכנת הקובץ'))
  const {check,note}=besideVersion(c.messages,doc,result.doc,he?'he':'en',h.known)
  if(!source)return {content:result.content+(note?' '+note:''),...(check?{check}:{}),writing:await publish(c.id,result.doc,order?.format??doc.format,h.signal,doc.id,doc.media)}
  const command=literalCommand(text.body,result.doc.body,result.pairs??[])
  if(command&&savedOfficeRevision(c,command,[]))
    return {...await writeDocument({c,messages:[{...last,content:command}],action:'write',locale:he?'he':'en',signal:h.signal,phase:h.phase,ui:h.ui,write:()=>Promise.reject(Error('writing_unchanged'))}),content:result.content}
  const pair=result.pairs?.find(pair=>pair.was&&pair.now&&!/["“”״\n]/u.test(pair.was+pair.now))
  return {content:he?'לא שיניתי כלום, כדי שהעיצוב והתמונות בקובץ המקורי לא יאבדו. '+(doc.format==='xlsx'?'כתבו לי איזה תא לשנות, למשל: שנה את B3 ל"'+(pair?.now??'נועה כהן')+'"':pair?'כתבו לי בדיוק מה להחליף, למשל: תחליף את "'+pair.was+'" ב"'+pair.now+'"':'את זה צריך להוסיף בקובץ עצמו.'):
    'I did not change anything, so that the layout and pictures of the original file are not lost. '+(doc.format==='xlsx'?'Tell me which cell to change, for example: Set B3 to "'+(pair?.now??'Noa Cohen')+'"':pair?'Tell me exactly what to replace, for example: Replace "'+pair.was+'" with "'+pair.now+'"':'This has to be added in the file itself.')}
}
/** Do the words of this correction stand in the answer that the chat just gave? */
function inAnswer(request:string,answer:Message){
  const words=(text:string)=>text.toLowerCase().match(/\d[\d.,:/-]*\d|\d|\p{L}{3,}/gu)??[],said=new Set(words(answer.content)),named=words(request).filter(word=>/\d/u.test(word)||word.length>3)
  return named.length>0&&named.filter(word=>said.has(word)).length>=Math.min(2,named.length)
}
