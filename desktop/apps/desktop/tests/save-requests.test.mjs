import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

// "Save the letter as a PDF." asks for the file of the text above. The local model
// cannot make files. It refused, or it wrote its refusal over the letter.
const compiler=await rolldown({platform:'node',input:'save',plugins:[{
  name:'save',resolveId(id){if(id==='save')return '\0save';if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){
    if(id==='\0save')return ['agent','writingRun'].map(name=>'export * from '+JSON.stringify(process.cwd()+'/src/chat/'+name+'.ts')).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message,events})=>globalThis.saveInvoke(op,message,events)'
  }
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {canExport,execute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const hebrew=text=>/[א-ת]/u.test(text)
let count=0
const id=()=>'m'+ ++count
const letter={en:['Write a letter to my landlord Mr. Novak. The heating does not work.',{title:'Heating',body:'Dear Mr. Novak,\n\nThe heating does not work.\n\nKind regards,\nNoa Levi'}],
  he:['תכתבי לי מכתב לבעל הדירה מר נובק, החימום לא עובד.',{title:'תיקון החימום',body:'שלום מר נובק,\n\nהחימום לא עובד.\n\nבברכה,\nנועה לוי'}]}
const message={en:['Write a message to my neighbour Ruth that I will water her plants next week.','Hi Ruth, I will water your plants next week. Noa'],
  he:['תכתבי הודעה לשכנה שלי רות שאני אשקה לה את העציצים בשבוע הבא.','היי רות, אשקה לך את העציצים בשבוע הבא. נועה']}
const question={en:['What can I cook with rice and two eggs?','You can make fried rice with egg.']}
const summary={en:['Give me a summary of the meeting notes.','The meeting moved to Friday.']}
/** A conversation with these texts, in this order. A letter is a document, the others stand in the chat. */
function talk(...texts){
  const c={id:'owner',model:'fixture',policy:'off',versions:[],messages:[]}
  for(const [request,made] of texts){
    const writing=typeof made==='string'?undefined:{id:id(),owner:'owner',format:'docx',name:made.title+'.docx',hash:'b'.repeat(64),bytes:900,...made}
    c.messages.push({id:id(),role:'user',mode:'auto',content:request},{id:id(),role:'assistant',state:'done',content:writing?'Your document is ready.':made,...(writing?{writing}:{})})
    if(writing)c.writingId=writing.id
  }
  return c
}
async function ask(t,c,request,answer='THE MODEL WAS ASKED'){
  let asked=0,read=''
  globalThis.isTauri=true
  globalThis.saveInvoke=async(op,m)=>{
    if(op==='studio'&&m.op==='capabilities')return {platform:'fixture',version:'1',tools:{localChat:true,project:true,preview:true}}
    if(op==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(op==='studio'&&m.op==='write_document')return {name:'draft.'+m.format,bytes:540,hash:'a'.repeat(64)}
    if(op==='studio'&&m.op==='verify_document')return {matches:true}
    if(op==='infer'&&m.op==='models')return {models:['fixture']}
    asked++
    if(m.purpose==='writing')read=m.messages.slice(1).map(turn=>turn.content).join('\n')
    return {type:'done',inputTokens:9,outputTokens:9,text:m.purpose==='orchestrate'?JSON.stringify({steps:[{tool:'chat',argument:''}],format:'none',scope:'structure'}):m.purpose==='route'?JSON.stringify({scope:'structure',goal:'',action:'chat'}):answer}
  }
  t.after(()=>{delete globalThis.saveInvoke;delete globalThis.isTauri})
  const live={...c,messages:[...c.messages,{id:id(),role:'user',mode:'auto',localOnly:true,content:request,...(c.writingId?{inputWriting:c.writingId}:{})}]}
  const result=await execute(live,hebrew(request)?'he':'en',{signal:new AbortController().signal,phase(){},delta(){}}).catch(error=>({error:String(error?.message??error)}))
  return {asked,read,file:result.writing,content:result.content}
}

test('every usual way to ask for the letter as a file gives the letter, without the model',async t=>{
  for(const [request,format] of [
    ['Save it as a PDF.','pdf'],['Save the letter as a PDF.','pdf'],['Please save the letter as a PDF.','pdf'],['I need it as a PDF.','pdf'],['I need the letter as a PDF, please.','pdf'],
    ['Can you export the letter as PDF?','pdf'],['Could you please save it as a Word file?','docx'],['Can I have the letter as a PDF?','pdf'],['Can I get it in Word?','docx'],
    ['I would like to have the letter as a PDF.','pdf'],['Convert the letter to PDF.','pdf'],['Make it a PDF.','pdf'],['Turn the letter into a PDF.','pdf'],['The letter as a PDF, please.','pdf'],
    ['I need a PDF of the letter.','pdf'],['Give me the letter as a Word document.','docx'],['Send me the letter as a PDF.','pdf'],['Create a PDF of the letter.','pdf'],['Export my letter to Word.','docx'],
    ['תשמור את זה כ-PDF.','pdf'],['תשמרי את המכתב כ-PDF.','pdf'],['אני צריכה את זה כ-PDF.','pdf'],['אפשר את המכתב ב-PDF?','pdf'],['אפשר לקבל את המכתב כקובץ PDF?','pdf'],
    ['תכיני את המכתב כ-PDF בבקשה.','pdf'],['שמרי את המכתב כקובץ Word','docx'],['תוכלי לשמור את המכתב כ-PDF?','pdf'],['תני לי את המכתב כ-PDF','pdf'],['את המכתב כ-PDF בבקשה','pdf'],
    ['תהפכי את המכתב ל-PDF','pdf'],['אני רוצה את המכתב בוורד','docx'],['תייצאי את המכתב ל-Word','docx'],['תורידי לי את זה כ-PDF','pdf'],
  ]){
    const [,doc]=letter[hebrew(request)?'he':'en'],{asked,file}=await ask(t,talk(letter[hebrew(request)?'he':'en']),request)
    assert.equal(asked,0,request)
    assert.deepEqual([file?.format,file?.title,file?.body],[format,doc.title,doc.body],request)
  }
})

test('praise, thanks and "do not change anything" around the wish still give the text itself, without the model',async t=>{
  // The small model wrote the text again for these. A Hebrew letter came back with another apartment number, a message with steps for saving.
  for(const [request,format] of [
    ['Perfect, save it as a PDF.','pdf'],['Great! Save it as a PDF.','pdf'],['I like it. Save it as a PDF, please.','pdf'],['I like it and save it as a PDF.','pdf'],['Looks good. Please save it as a Word file.','docx'],['Save it as a PDF. Thanks!','pdf'],
    ['That is great, thank you! Can you save it as a PDF?','pdf'],['Good. Save it as a PDF now.','pdf'],['Do not change anything, just save it as a PDF.','pdf'],['Yes, save it as a Word file.','docx'],['👍 Save it as a PDF','pdf'],['Great, now as a PDF.','pdf'],
    ['מעולה, תשמרי את זה כ-PDF.','pdf'],['יפה מאוד! תשמרי כ-PDF.','pdf'],['מצוין. תשמרי את זה כ-Word.','docx'],['אהבתי, תשמרי את זה כ-PDF.','pdf'],['תשמרי את זה כ-PDF, תודה רבה.','pdf'],['אל תשני כלום, רק תשמרי את זה כ-PDF.','pdf'],['מושלם, ותשמרי את זה כ-PDF.','pdf'],
  ])for(const text of [letter,message]){
    const made=text[hebrew(request)?'he':'en'],{asked,file}=await ask(t,talk(made),request)
    assert.deepEqual([asked,file?.format,file?.body],[0,format,made[1].body??made[1]],request)
  }
  for(const request of ['Good. The PDF is what I need.','OK, but save the other one as a PDF.','Do not save it as a PDF.','Perfect. Make a PDF about cats.','Thanks for the PDF.','תודה. זה PDF?','יופי. תכיני PDF על חתולים.','אל תשמרי כ-PDF.'])
    assert.equal(canExport(talk(letter[hebrew(request)?'he':'en']),request,[]),false,request)
})

test('a corrected name and the file in one request are both done, and the wish for the file is no part of the name',async t=>{
  // The letter was signed "דנה כהן, ותשמרי כ-PDF".
  const open={en:[letter.en[0],{title:'Heating',body:'Dear Mr. Novak,\n\nThe heating does not work.\n\nKind regards,\n[Your Name]'}],he:[letter.he[0],{title:'תיקון החימום',body:'שלום מר נובק,\n\nהחימום לא עובד.\n\nבברכה,\n[שמך]'}]}
  for(const [texts,request,format,part] of [
    [[open.en],'My name is Dana Cohen, save it as a PDF.','pdf',/regards,\nDana Cohen$/u],[[open.en],'Replace Mr. Novak with Mr. Berg and save it as a PDF.','pdf',/^Dear Mr\. Berg,/u],[[open.en],'It is for Mr. Berg, not Mr. Novak. Save the letter as a PDF, please.','pdf',/^Dear Mr\. Berg,/u],
    [[open.he],'תחליפי את השם שלי לדנה כהן ותשמרי כ-Word.','docx',/בברכה,\nדנה כהן$/u],[[open.he],'השם שלי דנה כהן, ותשמרי כ-PDF.','pdf',/בברכה,\nדנה כהן$/u],[[open.he],'תוסיפי את השם שלי, דנה כהן, ותשמרי כ-PDF.','pdf',/בברכה,\nדנה כהן$/u],
    [[open.he],'קוראים לי ורד כהן. תשמרי כ-PDF.','pdf',/בברכה,\nורד כהן$/u],
    // The wish alone would save the message, or the letter that it names.
    [[message.en],'It is for Rina, not Ruth. Save it as a PDF.','pdf',/^Hi Rina, I will water your plants next week\. Noa$/u],[[open.en,message.en],'Replace Ruth with Rina and save the message as a Word file.','docx',/^Hi Rina, I will water/u],
    [[open.en,message.en],'Replace Mr. Novak with Mr. Berg and save the letter as a PDF.','pdf',/^Dear Mr\. Berg,/u],[[open.he,message.he],'תחליפי את רות לרינה ותשמרי כ-PDF.','pdf',/^היי רינה, אשקה לך את העציצים בשבוע הבא\. נועה$/u],
  ]){
    const {asked,file}=await ask(t,talk(...texts),request),said=texts.map(([q])=>q.slice(0,20)).join(' + ')+' | '+request
    assert.deepEqual([asked,file?.format],[0,format],said);assert.match(file.body,part,said);assert.doesNotMatch(file.body,/pdf|word|תשמרי/iu,said)
  }
})

test('the model reads nothing about the file that the program makes, unless it can be a part of the text',async t=>{
  // Told about saving, the small model wrote steps for it below the letter, or that it cannot save.
  const made=text=>text.en?'Dear Mr. Novak,\n\nPlease repair the heating.\n\nNoa Levi':'שלום מר נובק,\n\nנא לתקן.\n\nנועה לוי'
  for(const [request,reads] of [
    ['Make it shorter and save it as a PDF.','Make it shorter.'],['Save it as a Word file and make it friendlier.','make it friendlier.'],['Make it more formal. Save it as a PDF, thanks.','Make it more formal.'],['תקצרי את זה ותשמרי כ-PDF.','תקצרי את זה.'],['תכתבי את זה יותר רשמי, ואז תשמרי כ-Word.','תכתבי את זה יותר רשמי.'],
    ['Change the last sentence, then save it as a PDF.','Change the last sentence.'],['Tell him to come on Friday. Save it as a PDF.','Tell him to come on Friday.'],['Add that I am at home after 18:00 and save it as a PDF.','Add that I am at home after 18:00.'],['תגידי לו שאני מחכה ותשמרי כ-PDF.','תגידי לו שאני מחכה.'],
    // The wish can also be a part of the text, so every word of it stays.
    ...['Tell him to open the form and save it as a PDF.','Add that he should open the form and save it as a PDF.','Write him instructions. Open the form. Save it as a PDF.','Tell him: open the form and save it as a PDF.','תגידי לה שתפתח את הטופס ותשמור אותו כ-PDF.',
      'Make it shorter.','Tell him about the PDF.'].map(request=>[request,request]),
  ]){
    const he=hebrew(request),how=he?'איך שומרים את זה כ-PDF?':'How do I save it as a PDF?',saves=he?'כתבו "שמרו את זה כ-PDF", ואכין את הקובץ בדיוק מהטקסט הזה.':'Write “Save it as a PDF.” I then make the file from exactly this text.'
    for(const asked of [[],[[how,saves]]]){
      const {read}=await ask(t,talk(letter[he?'he':'en'],...asked),request,made({en:!he}))
      assert.ok(read.endsWith('\n'+reads),request+' // '+read.slice(-160));assert.ok(!read.includes(how)&&!read.includes(saves),request)
    }
  }
})

test('after a message in the chat, "it" is this message, and a name still picks the letter',async t=>{
  for(const [texts,request,part,title] of [
    [[letter.en,message.en],'Save it as a PDF.','Hi Ruth','Message'],[[letter.en,message.en],'Save the message as a PDF.','Hi Ruth','Message'],
    [[letter.en,message.en],'Save the letter as a PDF.','Dear Mr. Novak','Heating'],[[message.en],'I need it as a Word file.','Hi Ruth','Message'],
    [[letter.he,message.he],'תשמרי את זה כ-PDF','היי רות','הודעה'],[[letter.he,message.he],'תשמרי את המכתב כ-PDF','שלום מר נובק','תיקון החימום'],
    [[letter.en,question.en],'Save it as a PDF.','Dear Mr. Novak','Heating'],[[message.en,letter.en],'Save it as a PDF.','Dear Mr. Novak','Heating'],
    [[letter.en,question.en],'Save the letter as a PDF.','Dear Mr. Novak','Heating'],[[letter.en,['I like it.','Good. The document stays as it is.']],'Save the letter as a PDF.','Dear Mr. Novak','Heating'],
    [[letter.en,summary.en],'Save the summary as a PDF.','The meeting','Give me a summary of the meeting notes.'],
  ]){
    const {asked,file}=await ask(t,talk(...texts),request),said=texts.map(([q])=>q.slice(0,20)).join(' + ')+' | '+request
    assert.equal(asked,0,said)
    assert.ok(file?.body.startsWith(part),said+': '+file?.body)
    assert.equal(file.title,title,said)
  }
})

test('the file never holds another text than the one that was named',()=>{
  for(const [texts,request] of [[[message.en,letter.en],'Save the message as a PDF.'],[[letter.en,question.en],'Save the list as a PDF.'],[[letter.en,question.en],'Save the summary as a Word file.']])
    assert.equal(canExport(talk(...texts),request,[]),false,request)
})

test('a request that wants more than the file is not taken for one',()=>{
  for(const request of ['Make the letter shorter and save it as a PDF.','Write a letter to Ruth as a PDF.','What is a PDF?','How do I save the letter as a PDF?','Translate the letter and save it as a PDF.',
    'I need a new letter as a PDF.','I need the letter by Friday.','Save the date in the letter.','Can you make the letter friendlier?','I need it in English.',
    'תקצרי את המכתב ותשמרי כ-PDF.','איך שומרים את המכתב כ-PDF?','תכתבי מכתב לרות כ-PDF.','אני צריכה את המכתב עד יום שישי.','אפשר את המכתב באנגלית?'])
    assert.equal(canExport(talk(letter[hebrew(request)?'he':'en']),request,[]),false,request)
})

test('"the letter" is not the older one when another letter came up in the chat',async t=>{
  // Found in the review of the first version of this rule: a PDF of the letter to the landlord came instead.
  for(const [older,question,answer,request] of [
    [letter.en,'Please correct my letter: Dear aunt Rose, thank you for the cakes. Nora','Dear aunt Rose, thank you for the cake. Nora','Save the letter as a PDF.'],
    [letter.en,'How would the letter sound in French?','Cher Monsieur Novak,\n\nle chauffage est en panne.','I need the letter as a PDF.'],
    [letter.he,'תתקני את המכתב שלי: דודה רות היקרה, תודה על העוגות. נועה','דודה רות היקרה, תודה על העוגה. נועה','תשמרי את המכתב כ-PDF.'],
  ]){
    const {file,asked}=await ask(t,talk(older,[question,answer]),request)
    assert.ok(asked>0&&file?.body!==older[1].body,question+' // '+request)
  }
  const {file,asked}=await ask(t,talk(letter.en,['Thank you, the letter is great!','You are welcome.']),'Save the letter as a PDF.')
  assert.equal(file.body,letter.en[1].body);assert.equal(asked,0)
})

test('the file holds the text that is meant, also after thanks, a refusal, a question or another document',async t=>{
  const glad=['I like it.','Glad you like it!'],liked=['אהבתי','שמחה שאהבת!'],saved=(request,title,[,body])=>[request,{title,body}]
  const report=['Write a report about our garden.',{title:'Garden',body:'The garden is green.\n\nWe planted trees.'}]
  const cake=['Write a message to Ruth to thank her for the cake.','Hi Ruth, thank you so much for the delicious cake. We all loved it. Noa'],short=['Make it shorter.','Thank you so much, Ruth! 😊']
  for(const [texts,request,part] of [
    // The PDF said "Glad you like it!"
    [[letter.en,message.en,glad],'Save it as a PDF.','Hi Ruth'],[[letter.en,message.en,['Thanks!','You are welcome!']],'Save the message as a Word file.','Hi Ruth'],
    [[message.en,['Thanks!','You are welcome!']],'Save it as a PDF.','Hi Ruth'],[[letter.he,message.he,liked],'תשמרי את זה כ-PDF','היי רות'],[[letter.en,glad],'Save it as a PDF.','Dear Mr. Novak'],
    // Recorded from the small model after praise in words that the program does not know. The PDF said "Thanks, Tom! 😊".
    ...[['You are the best!','Thanks, Tom! 😊'],['I am impressed.','Thank you! I\'m glad you liked it. 😊'],['That is so sweet of you!','Thank you — that means a lot! 😊'],['You saved my day!','Thanks for the kind words! 😊']]
      .flatMap(turn=>[[[message.en,turn],'Save it as a PDF.','Hi Ruth'],[[letter.en,message.en,turn],'Save it as a PDF.','Hi Ruth'],[[letter.en,turn],'Save it as a PDF.','Dear Mr. Novak']]),
    ...[['הצלת אותי!','תודה על ההערה! 😊'],['איזה כיף, תודה לך!','בשמחה! 😊']].map(turn=>[[message.he,turn],'תשמרי את זה כ-PDF','היי רות']),
    // A text that begins with thanks is still the text.
    [[message.en,['Write her a thank-you note for the cake.','Thank you for the cake, Ruth! Noa']],'Save it as a PDF.','Thank you for the cake'],[[message.en,['And one for Paul.','Thanks, Paul, for coming on Friday! Noa']],'Save it as a PDF.','Thanks, Paul'],
    [[message.en,['Write a thank-you card for Ruth.','Thank you, Ruth! 😊']],'Save it as a PDF.','Thank you, Ruth!'],[[message.he,['ומה כותבים על השלט?','תודה שבאתם!']],'תשמרי את זה כ-PDF','תודה שבאתם'],
    // Also when a change left only the thanks, and when the person asked for them. The file held the longer message.
    ...[['Make it shorter.','Thank you so much, Ruth! 😊'],['Only one sentence.','Thanks a lot, Ruth!']].flatMap(turn=>[[],[letter.en]].map(first=>[[...first,['Write a message to Ruth to thank her for the cake.','Hi Ruth, thank you so much for the delicious cake. We all loved it. Noa'],turn],'Save it as a PDF.',turn[1].slice(0,16)])),
    [[message.en,['Just say thank you.','Thank you, Ruth!']],'Save it as a PDF.','Thank you, Ruth!'],
    [[['Write an answer to Ruth. She thanked me for the plants.','Hi Ruth, you are very welcome! It was a pleasure to look after them. Noa'],['Make it shorter.','You are very welcome, Ruth! 😊']],'Save it as a PDF.','You are very welcome, Ruth!'],
    [[['תכתבי הודעת תודה לרות על העוגה','היי רות, תודה רבה על העוגה הטעימה. כולנו אהבנו אותה. נועה'],['תקצרי את זה.','תודה רבה על העוגה, רות! 😊']],'תשמרי את זה כ-PDF','תודה רבה על העוגה, רות!'],
    // "Happy birthday" says no thanks, so this is an answer to the praise.
    [[['Write a birthday message to Emma.','Happy birthday, Emma! I hope you have a wonderful day. Noa'],['You are the best!','Thank you! I\'m glad you liked it. 😊']],'Save it as a PDF.','Happy birthday, Emma!'],
    // After praise it is only an answer, also when the message itself says thanks. Recorded from the small model.
    ...[['ur the best','Thank you, Noa. 😊'],['ur amazing','Thank you!'],['i love this app','Thank you for your kind words! 😊']].map(turn=>[[cake,turn],'Save it as a PDF.','Hi Ruth']),
    [[['תכתבי הודעה לדיירים שהמים יהיו סגורים מחר','דיירים יקרים, המים יהיו סגורים מחר. תודה על ההבנה. נועה'],['את מדהימה!','תודה על המילה! 😊']],'תשמרי את זה כ-PDF','דיירים יקרים'],
    // A shorter text names the person whom it is for, also when the program does not know the words of the wish.
    ...[['tiny version','Thanks, Anna.'],['In three words.','Thank you so much.']].map(turn=>[[['Write a short thank-you note for my teacher Anna.','Dear Anna, thank you for everything you taught me this year.'],turn],'Save it as a PDF.',turn[1]]),
    // The note that the app puts in front of a message does not hide the name.
    [[['Write an answer to Ruth. She thanked me for the plants.','This is my best explanation from the available local knowledge. I could not independently verify the details.\n\nHi Ruth, you are very welcome! It was a pleasure to look after them. Noa'],['tiny version','You are very welcome, Ruth! 😊']],'Save it as a PDF.','You are very welcome, Ruth!'],
    // Praise before and after the short text.
    ...[[cake,glad,short],[cake,short,['You are the best!','Thanks, Noa! 😊']]].map(texts=>[texts,'Save it as a PDF.','Thank you so much, Ruth!']),
    // Other everyday ways to ask. The PDF of the first one ended with "You can copy this text and paste it into any word processor".
    ...['And now as a PDF, please.','Can you save it as a PDF for me?','Give it to me as a PDF.','Save it as a PDF again.','Save it as a PDF so I can print it.'].map(request=>[[message.en],request,'Hi Ruth']),
    ...['ועכשיו תשמרי כ-PDF','תשמרי את זה כ-PDF להדפסה','ההודעה PDF בבקשה'].map(request=>[[message.he],request,'היי רות']),
    // "Great!" after an offer brought a new text.
    [[message.en,['Great!','Hi Ruth, your plants get water next week. Noa']],'Save it as a PDF.','Hi Ruth, your plants get'],
    // The saved message was open, or the report, and came again.
    [[letter.en,message.en,saved('Save it as a PDF.','Message',message.en)],'Save the letter as a PDF.','Dear Mr. Novak'],[[letter.en,report],'Save the letter as a PDF.','Dear Mr. Novak'],
    [[report,letter.en],'Save the report as a PDF.','The garden'],[[letter.he,message.he,saved('תשמרי את זה כ-PDF','הודעה',message.he)],'תשמרי את המכתב כ-PDF','שלום מר נובק'],
    // A refusal is no message.
    [[letter.en,['Write a message to my neighbour Ruth.','I\u2019m sorry, but I can\u2019t help with that.']],'Save it as a PDF.','Dear Mr. Novak'],
  ]){
    const {asked,file}=await ask(t,talk(...texts),request),said=texts.map(([q])=>q.slice(0,20)).join(' + ')+' | '+request
    assert.equal(asked,0,said)
    assert.ok(file?.body.startsWith(part),said+': '+file?.body)
  }
  for(const [texts,request] of [[[message.en,question.en],'Save the message as a PDF.'],[[question.en],'Save the letter as a PDF.'],
    [[letter.en,['How would you say that in French?','Le chauffage est en panne.']],'Save the text as a PDF.'],[[letter.en],'I need a word.'],[[letter.en],'A word for me?'],[[letter.en],'Can I have a word?']])
    assert.equal(canExport(talk(...texts),request,[]),false,request)
})

test('a question about the kind of the file makes no file and changes nothing',async t=>{
  // "זה קובץ Word?" made a Word file. "זה PDF?" went to the writer, and its refusal was the answer.
  for(const [lang,requests] of Object.entries({en:['Is this a PDF?','This is a PDF?','Is the letter already a PDF?','It’s a Word file?'],
    he:['זה PDF?','זה קובץ Word?','זה כבר PDF?','האם זה PDF?','המכתב PDF?','המכתב הזה כבר קובץ Word?','הקובץ PDF?','זה ב-PDF?','עכשיו זה PDF?','זה PDF עכשיו?','כן, זה PDF?','זה Word עכשיו?','עכשיו המכתב PDF?']}))
    for(const request of requests){
      const {asked,file,content}=await ask(t,talk(letter[lang]),request,'It is a Word file.')
      assert.deepEqual([asked,file],[1,undefined],request);assert.match(content,/It is a Word file/u,request)
    }
  for(const request of ['This as a PDF?','The letter as a PDF?','PDF?'])assert.equal(canExport(talk(letter.en),request,[]),true,request)
  for(const request of ['המכתב כ-PDF?','את המכתב ב-PDF?','אפשר את זה ב-PDF?','קובץ Word?','כ-PDF?','המכתב PDF בבקשה'])assert.equal(canExport(talk(letter.he),request,[]),true,request)
})

test('how to make a file of the letter is no part of the letter',async t=>{
  // Recorded from the small model after "How do I save the letter as a PDF?". The PDF for the landlord ended with these steps.
  const short={en:'Dear Mr. Novak,\n\nPlease repair the heating.\n\nNoa Levi',he:'שלום מר נובק,\n\nנא לתקן.\n\nנועה לוי'}
  const above={en:'I can\'t save files or generate PDFs directly. However, I can help you make the letter shorter and ready for you to save as a PDF yourself.\n\nHere’s a shorter version of your letter:\n\n---\n\n',
    he:'המסמך שהועלה הוא מכתב מוכן בפורמט `.docx` (Word), לא PDF.\n\nההצגה של המכתב כ-PDF לא נעשת בפלטפורמה המבוקשת, ולכן לא ניתן להפיק את המכתב כ-PDF בזמנם של הבקשה.\n\nלכבודך, הנה גרסה קצרה של המכתב:\n\n---\n\n'}
  for(const [locale,request,steps] of [
    ['en','Make the letter shorter and save it as a PDF.','To save this as a PDF:\n\n1. Copy the text above.\n2. Open a word processor (like Word or Google Docs).\n3. Paste the text.\n4. Click **File** > **Download** > **PDF**.\n5. Save the file to your device.\n\nLet me know if you\'d like a version with a different tone or more detail.'],
    ['en','Make the letter shorter and save it as a PDF.','Now you can copy this text and paste it into a word processor (like Word or Google Docs), then save it as a PDF using the steps I showed earlier.\n\nLet me know if you\'d like a version with a different tone or more detail.'],
    ['en','Make it shorter.','To save this as a PDF, copy the text into Word.'],
    ['he','תקצרי את המכתב ותשמרי כ-PDF.','המסמך שכתבתי הוא טקסט מוכן.  \nכדי לשמור אותו כ-PDF, יש להפוך אותו למסמך Word (.docx) ולשמור אותו כ-PDF באמצעות תוכנת מחשב (כמו Microsoft Word או Google Docs).'],
  ])for(const before of /pdf/iu.test(request)?['',above[locale]]:['']){
    const {asked,file}=await ask(t,talk(letter[locale]),request,before+short[locale]+'\n\n---\n\n'+steps)
    assert.equal(file?.body,short[locale],request+' // '+steps.slice(0,40));assert.equal(asked,1,request)
  }
  // The person asks for such a part, the letter had it before, or it says something else.
  const own='To save the form as a PDF, open it in Word.',attached='Attached: the contract as a PDF.'
  for(const [c,request,below] of [[talk(letter.en),'Add below a line how to save the letter as a PDF in Word.',own],[talk(letter.en),'Make it shorter.',attached],[talk(letter.en),'Make it shorter.','P.S. Please copy my brother on your answer.'],
    [talk(['Write a letter to my landlord Mr. Novak.',{title:'Heating',body:letter.en[1].body+'\n\n---\n\nTo save the attached form as a PDF, please open it in Word first.'}]),'Make it shorter.',own]]){
    const {file}=await ask(t,c,request,short.en+'\n\n---\n\n'+below)
    assert.equal(file?.body,short.en+'\n\n---\n\n'+below,request+' // '+below)
  }
})

test('"How do I save it as a PDF?" gets the sentence that does it, and the text before it stays the one to save',async t=>{
  // The small model named a tool, said "The PDF has been created" without one, or made a PDF of its instructions.
  for(const [text,request,answer] of [
    [letter.en,'How do I save the letter as a PDF?','Save the letter as a PDF.'],[letter.en,'how can i save this as a pdf','Save it as a PDF.'],[letter.en,'OK, how do I get the letter in Word?','Save the letter as a Word file.'],
    [letter.en,'What’s the best way to save this as a PDF?','Save it as a PDF.'],[letter.en,'Can you tell me how to turn the letter into a PDF?','Save the letter as a PDF.'],[letter.en,'How do I make a PDF?','Save it as a PDF.'],
    [message.en,'How do I save the message as a PDF?','Save the message as a PDF.'],[message.en,'How do I make a PDF?','Save it as a PDF.'],[question.en,'How do I save this as a PDF?','Save it as a PDF.'],
    [letter.he,'איך שומרים את המכתב כ-PDF?','שמרו את המכתב כ-PDF'],[letter.he,'איך אני שומרת את זה כ-PDF?','שמרו את זה כ-PDF'],[letter.he,'איך אפשר לקבל את המכתב ב-Word?','שמרו את המכתב כקובץ Word'],
    [letter.he,'מה הדרך הכי קלה להפוך את המכתב ל-PDF?','שמרו את המכתב כ-PDF'],[letter.he,'איך עושים PDF?','שמרו את זה כ-PDF'],[message.he,'תודה! איך שומרים את ההודעה כ-PDF?','שמרו את ההודעה כ-PDF'],
  ]){
    const {asked,file,content}=await ask(t,talk(text),request)
    assert.deepEqual([asked,file],[0,undefined],request)
    assert.equal(content,hebrew(request)?'כתבו "'+answer+'", ואכין את הקובץ בדיוק מהטקסט הזה.':'Write “'+answer+'” I then make the file from exactly this text.',request)
    // The proposed sentence does it. An answer from an older version stays in the chat and is no text to save either.
    for(const said of [content,'You can use the **pdfWrite** tool.\n\n1. Open it.\n2. Convert it.\n\nThe PDF has been created and is ready for download.'])for(const thanks of [[],[['Thanks!','You are welcome.']]]){
      const saved=await ask(t,talk(text,[request,said],...thanks),answer)
      assert.equal(saved.asked,0,request+' > '+answer);assert.equal(saved.file?.body,text[1].body??text[1],request+' > '+answer)
      assert.equal(saved.file.format,/word/iu.test(answer)?'docx':'pdf',answer)
    }
  }
  // These ask about something else, or nothing is there to save.
  for(const [texts,request] of [
    ...['How do I convert PDF to Word?','How do I save a PDF as Word?','How do I save my photos as a PDF?','How do I save the letter?','How do I save the letter as a PDF in Google Docs?','How do I make a PDF smaller?','How do I write a letter in Word?',
      'How do I save my cv as a PDF?','How do I turn it into an article?','How do I save the letter as a PDF? My neighbour wants to know.','How can I save it as a PDF and send it to Mr. Novak?','How do I get a word?'].map(request=>[[letter.en],request]),
    ...['איך הופכים PDF ל-Word?','איך שומרים קובץ Word כ-PDF?','איך שומרים את המכתב?','איך שומרים את המכתב כ-PDF בגוגל דוקס?','איך עושים PDF קטן יותר?','איך כותבים מכתב ב-Word?','איך אומרים PDF בעברית?'].map(request=>[[letter.he],request]),
    [[question.en],'How do I make a PDF?'],[[],'How do I save this as a PDF?'],
  ])assert.ok((await ask(t,talk(...texts),request)).asked>0,request)
})

test('what the model says about its new version or about the file is no part of the letter',async t=>{
  // Recorded in the packaged app from "Make the letter shorter and save it as a PDF."
  const short='Dear Mr. Novak,\n\nThe heating has not worked since Monday. I kindly ask you to repair it by Friday.\n\nBest regards,\nNoa Levi'
  const remark='✅ This version is shorter and clearer.  \n📌 The PDF has been generated and is ready for download.  \n\nYou can now save it to your device. Let me know if you\'d like any further adjustments.'
  const long=[letter.en[0],{title:'Heating',body:'Dear Mr. Novak,\n\nI hope this message finds you well. I am writing to inform you that the heating in my apartment has not been working since Monday. This has made the rooms very cold.\n\nI kindly ask that you arrange for a repair by Friday.\n\nBest regards,\nNoa Levi'}]
  const {asked,file}=await ask(t,talk(long),'Make the letter shorter and save it as a PDF.',short+'\n\n'+remark)
  assert.deepEqual([asked,file?.format,file?.body],[1,'pdf',short])
})
