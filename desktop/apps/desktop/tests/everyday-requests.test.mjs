import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'
import {briefChange,changesPoint,documentChange,mayBeProgram,onlyStates,onlyStyle,requestWords} from '../src/chat/requestWords.ts'
import {changedNumbers,keepNumbers as keepNumbersFor,refuses,splitDocument,titleAfter,withoutSavingTalk} from '../src/chat/writingFormat.ts'
import {savedKind,savesOpenText} from '../src/chat/savedAs.ts'
import {mathDelimiters} from '../src/chat/mathText.ts'
import {unified} from 'unified'
import markdown from 'remark-parse'
import gfm from 'remark-gfm'
import math from 'remark-math'

// The answers of the model below were given by the recommended local model.
// They pass through the real agent. Files and model calls are in memory.
const compiler=await rolldown({platform:'node',input:'src/chat/agent.ts',plugins:[{
  name:'everyday',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message,events})=>globalThis.everydayInvoke(op,message,events)'}
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {execute}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const keepNumbers=(text,source,request='')=>keepNumbersFor(text,source,request,onlyStyle(request))
const program={steps:[{tool:'project',argument:''},{tool:'read',argument:''}],format:'none',scope:'structure'}
// The model also returns plans that name one tool twice. Those are invalid.
const invalid={steps:[{tool:'project',argument:''},{tool:'read',argument:''},{tool:'project',argument:''}],format:'none',scope:'structure'}
const letter={id:'v1',owner:'owner',title:'Broken heater',format:'docx',name:'Broken heater.docx',hash:'b'.repeat(64),bytes:900,
  body:'Dear Mr. Thompson,\n\nThe heater stopped working on Monday. The flat is cold in the evening. Please send a technician this week.\n\nKind regards,\nNoa'}

function app(t,{plan=program,route={action:'project'},writing=[],chat='Here is the answer.',print=()=>{},saved=()=>true}={}){
  const calls=[],files=[],stopped=[]
  globalThis.isTauri=true
  globalThis.everydayInvoke=async(op,m,events)=>{
    if(op==='infer'&&m.op==='stop'){stopped.push(m.id);return {ok:true}}
    if(op==='studio'&&m.op==='capabilities')return {platform:'fixture',version:'1',tools:{localChat:true,project:true,preview:true}}
    if(op==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(op==='studio'&&m.op==='write_document'){
      print(m)
      files.push(m)
      return {name:'draft.'+m.format,bytes:540,hash:'a'.repeat(64)}
    }
    if(op==='studio'&&m.op==='verify_document')return {matches:saved(m.version)}
    if(op==='infer'&&m.op==='models')return {models:['fixture']}
    assert.equal(op+' '+m.op,'infer generate','A program was started after '+calls.map(call=>call.purpose).join(', '))
    calls.push(m)
    if(/^(?:project|build|repair|logic|style)/.test(m.purpose))throw Error('started_program')
    const text=m.purpose==='orchestrate'?JSON.stringify(plan):m.purpose==='route'?typeof route==='string'?route:JSON.stringify({scope:'structure',goal:'',...route}):
      m.purpose==='writing'?writing[Math.min(calls.filter(call=>call.purpose==='writing').length,writing.length)-1]:chat
    if(text?.endless){
      // The model writes until it is stopped or reaches its limit.
      let written=''
      for(let part=0;part<900&&!stopped.includes(m.id);part++){
        const next=part?text.endless:text.start+text.endless
        written+=next
        events.onmessage(next)
      }
      calls.at(-1).written=written.length
      return stopped.includes(m.id)?{type:'stopped',id:m.id}:{type:'done',inputTokens:9,outputTokens:9,text:written,truncated:true}
    }
    return {type:'done',inputTokens:9,outputTokens:9,...(typeof text==='string'?{text}:text)}
  }
  t.after(()=>{delete globalThis.everydayInvoke;delete globalThis.isTauri})
  return {calls,files,purposes:()=>calls.map(call=>call.purpose)}
}
const options=()=>({signal:new AbortController().signal,phase(){},delta(){}})
function chat(content,{document,...extra}={}){
  const messages=[{id:'q',role:'user',mode:'auto',localOnly:true,content,...(document?{inputWriting:document.id}:{})}]
  if(document)messages.unshift({id:'first',role:'user',mode:'auto',content:'Write a short letter to my landlord about a broken heater.'},
    {id:'made',role:'assistant',state:'done',content:'The document is ready.',writing:document})
  return {id:'owner',model:'fixture',policy:'off',versions:[],messages,...(document?{writingId:document.id}:{}),...extra}
}

test('a change to the selected document goes straight to the writer and keeps the earlier version',async t=>{
  for(const [request,locale] of [
    ['Make it shorter.','en'],['Change the tone to be more friendly.','en'],['Add a paragraph about the baby we have at home.','en'],
    ['Less formal.','en'],['Too long, please trim.','en'],['Can you make it more polite?','en'],
    ['קצר את זה.','he'],['שנה את הטון לידידותי יותר.','he'],['הוסף פסקה על התינוק שיש לנו בבית.','he'],
    ['פחות רשמי.','he'],['זה ארוך מדי.','he'],['אפשר לעשות את זה מנומס יותר?','he'],['תוסיפי שאני עובד מהבית.','he']
  ]){
    const {purposes,files}=app(t,{writing:['# Broken heater\n\nDear Mr. Thompson,\n\nThe heater is broken. Please fix it this week.\n\nNoa']})
    const c=chat(request,{document:letter}),before=structuredClone(c)
    const result=await execute(c,locale,options()).catch(error=>assert.fail(request+' '+error.message))
    assert.deepEqual(purposes(),['writing'],request)
    assert.equal(result.writing.parent,'v1',request)
    assert.notEqual(result.writing.id,'v1',request)
    assert.equal(files.length,1,request)
    assert.notEqual(files[0].version,'v1',request)
    assert.deepEqual(c,before,request)
  }
})

test('a revision that starts with its greeting keeps the title instead of failing',async t=>{
  // "Dear Mr. Thompson," was refused twice and the finished text was lost.
  const text='Dear Mr. Thompson,\n\nThe heater is broken. Please fix it this week.\n\nNoa'
  const {purposes,files}=app(t,{writing:[text]})
  const result=await execute(chat('Make it shorter.',{document:letter}),'en',options())
  assert.deepEqual(purposes(),['writing'])
  assert.equal(result.writing.title,'Broken heater')
  assert.equal(result.writing.body,text)
  assert.equal(files[0].title,'Broken heater')
})

test('the earlier title is not repeated, and new documents and translations need their own',async t=>{
  assert.deepEqual(splitDocument('**Broken heater**\n\nDear Dana,','Broken heater').body,'Dear Dana,')
  assert.deepEqual(splitDocument('## Broken heater\n\nDear Dana,','Broken heater').body,'Dear Dana,')
  assert.equal(splitDocument('# A warmer title\n\nDear Dana,','Broken heater').title,'A warmer title')
  assert.throws(()=>splitDocument('Dear Dana,\n\nThe heater is broken.'),/writing_title/)
  assert.throws(()=>splitDocument('  ','Broken heater'),/writing_title/)

  const missing=app(t,{writing:['Dear Mr. Thompson,\n\nThe heater is broken.']})
  await assert.rejects(execute(chat('Write a letter to my landlord about the heater.'),'en',options()),/writing_title/)
  assert.deepEqual(missing.purposes(),['writing','writing'])
  assert.deepEqual(missing.files,[])

  const translated=app(t,{writing:['לכבוד מר תומפסון,\n\nהתנור התקלקל.','# תנור מקולקל\n\nלכבוד מר תומפסון,\n\nהתנור התקלקל ביום שני.']})
  const result=await execute(chat('Translate it into Hebrew.',{document:letter}),'en',options())
  assert.deepEqual(translated.purposes(),['writing','writing'])
  assert.equal(result.writing.title,'תנור מקולקל')
})

test('a change does not damage the numbers of the earlier version',async t=>{
  // The local model damaged these numbers while it copied them.
  const body='Dear Mr. Thompson,\n\nI am available on Monday after 16:00. The repair costs $50.\n\nNoa\nUnit 3B'
  const {files}=app(t,{writing:['Dear Mr. Thompson,\n\nWe have a baby at home. I am available on Monday after -16:00. The repair costs $5 0.\n\nNoa\nUnit -3B']})
  const result=await execute(chat('Add a sentence about the baby we have at home.',{document:{...letter,body}}),'en',options())
  assert.equal(result.writing.body,'Dear Mr. Thompson,\n\nWe have a baby at home. I am available on Monday after 16:00. The repair costs $50.\n\nNoa\nUnit 3B')
  assert.doesNotMatch(JSON.stringify(files[0].blocks),/-16:00|\$5 0|-3B/u)

  const source='Unit 3B. Monday after 16:00. It costs $50 (last year $150). It takes 15 minutes, 3–5 people. Budget 2025: 1,200. Call 02-1234567. יום שלישי, 18:00–19:00 בפינת הקהילה.'
  for(const [damaged,right] of [['costs $15 0.','costs $150.'],['takes 1-5 minutes','takes 15 minutes'],['Budget 2-025','Budget 2025'],
    ['open 16:0-0 daily','open 16:00 daily'],['18:00–19:0- בפינת','18:00–19:00 בפינת'],['אחרי השעה -16:00.','אחרי השעה 16:00.']])
    assert.equal(keepNumbers(damaged,source),right)
  // A range, a list item, a grouped number or a phone number is not damaged.
  for(const text of ['It takes 1-5 days','- 16:00 lunch\n-16:00 again','Call 02-1234567, 10-12 cats','on 2025-12-24, 16:00-18:00','ב-16:00 או ב-3','1 000 000 and 10 000','-7 degrees','room 3 16:00'])
    assert.equal(keepNumbers(text,source),text)
  assert.equal(keepNumbers('takes 1-5 minutes',source,'Say that it takes 1-5 minutes'),'takes 1-5 minutes')
  assert.equal(keepNumbers('Unit -3B',source,'The unit is minus 3B'),'Unit -3B')
  assert.equal(keepNumbers('a[i -1]','a[i - 1]'),'a[i -1]')
  assert.equal(keepNumbers('until -17:30','until 16:00','Change it to 17:30'),'until 17:30')

  // One wrong digit looks like a real number. Its original is then missing.
  const invitation='Sunday, 20 April 2025, 8:00–12:00. Questions? (555) 123-4567. The hall costs 1,250 shekels and has 150 seats.'
  for(const [damaged,right] of [['Call (555) 120-4567.','Call (555) 123-4567.'],['Call (555) 120-457.','Call (555) 123-4567.'],['Sunday, 20 April 2005','Sunday, 20 April 2025'],
    ['Sunday, 20 April 20-2025','Sunday, 20 April 2025'],['from 8:00 to 12:0 PM','from 8:00 to 12:00 PM'],['8:0-12:00','8:00-12:00'],['It has 160 seats.','It has 150 seats.']])
    assert.equal(keepNumbers(damaged,invitation,'Make it shorter.'),right)
  // In Hebrew, "change" and "year" are the same word.
  assert.equal(keepNumbers('ב־20 באפריל 2005','ב־20 באפריל 2025','שנה את הטון'),'ב־20 באפריל 2025')
  assert.equal(keepNumbers('ב־20 באפריל 2026','ב־20 באפריל 2025','דחה את זה לשנה הבאה'),'ב־20 באפריל 2026')
  assert.equal(keepNumbers('Call (555) 120-4567.',invitation,'Fix the typos.'),'Call (555) 123-4567.')
  // A number that the earlier version had already damaged does not come back.
  assert.equal(keepNumbers('Tuesday, 18:00–19:00','Tuesday, 18:00–19:0','Make it warmer.'),'Tuesday, 18:00–19:00')
  assert.equal(keepNumbers('Call 120-4567.','Call 120-4-567.','Make it warmer.'),'Call 120-4567.')
  for(const [text,request] of [['Call (555) 123-4567 or (555) 123-4568.','Make it warmer.'],['It has 160 seats.','Raise the number of seats by ten.'],['Sunday, 20 April 2026','Move it to 2026'],
    ['Sunday, 20 April 2026','Move it to the next year.'],['We need 160 chairs.','Add a line about chairs.'],['It has 150 seats and 155 chairs.','Make it warmer.'],['The hall costs 1,300 shekels.','Round the amounts.']])
    assert.equal(keepNumbers(text,invitation,request),text)
})

test('everyday wordings for a change are understood without the model',async t=>{
  // The local model answered "Raise the rent" with an explanation why that is not possible.
  for(const request of ['Raise the rent to 4,500.','Lower the price to 50.','Set the date to May 3.','Postpone it by a week.','Double the price.','Sort the list by price.','Finish the letter.','Address it to Mr. Cohen.','Thank them at the end.',
    'Apologize for the delay.','Offer a discount.','Ask for a reply by Friday.','Tell her I will be late.','Let them know the date changed.','Bold the deadline.','Noa instead of Dana.','The name is Noa, not Dana.',
    'העלה את שכר הדירה ל-4,500.','תגדיל את הסכום.','קבע את התאריך ל-3 במאי.','תעביר את הפגישה ליום חמישי.','דחה את זה בשבוע.','תכפיל את המחיר.','תמיין את הרשימה לפי מחיר.','תשלים את המכתב.','תתנצל על העיכוב.','תזמין גם אותה.','תציע הנחה.','תפנה את זה למר כהן.','נועה במקום דנה.','השם הוא נועה, לא דנה.'])
    assert.equal(documentChange(request),true,request)
  for(const request of ['Call the landlord for me.','Call it a day.','Complete the sentence: The sky is...','Round the number 3.14159 to two digits.','Double the recipe for pancakes.','Continue our talk about Rome.','Lower my electricity bill: ideas.','Tell me a joke.','Set a timer for ten minutes.','Wish me luck.','What should I cook instead?','Thank you so much!',
    'תשלים את המשפט: השמיים הם','תעגל את 3.14159 לשתי ספרות.','תעביר לי את המלח.','תסמן לי את הערים הגדולות באיטליה.','תקבע לי תור לרופא.','תציע לי שלושה רעיונות למתנה.','תברך את אמא שלי ליום ההולדת.','תודה לך.'])
    assert.equal(documentChange(request),false,request)

  // A few words are about the last reply.
  const brief=['Not so formal.','Fewer words.','One paragraph only, please.','No bullet points.','Another paragraph about safety.','A better opening, please.','Half as long.','לא כל כך רשמי.','רק פסקה אחת.','בלי הפסקה האחרונה.','עוד פסקה על בטיחות.','פתיחה טובה יותר, בבקשה.']
  for(const request of brief){
    assert.equal(briefChange(request),true,request)
    const {purposes}=app(t,{writing:['# Broken heater\n\nDear Mr. Thompson,\n\nThe heater is broken since Monday. Please send someone.\n\nNoa']})
    assert.ok((await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())).writing,request)
    assert.ok(purposes().every(purpose=>purpose==='writing'),request)
  }
  for(const request of ['Not so fast.','Another joke.','Just a list of Italian cities, please.','More examples of idioms.','More details about the Eiffel Tower, please.','Only five names for a cat.','No, thank you.','Without sugar, how do I bake a cake?','A better way to boil eggs?',
    'לא כל כך הבנתי.','רק רשימה של ערים באיטליה.','עוד דוגמאות לניבים.','בלי סוכר, איך אופים עוגה?','עוד טיפים לחיסכון.','רק שאלה קצרה.'])
    assert.equal(briefChange(request),false,request)
  const c=chat('Fewer words.',{document:letter})
  c.messages.splice(-1,0,{id:'eggs',role:'user',mode:'auto',content:'What can I use instead of eggs?'},{id:'answer',role:'assistant',state:'done',content:'Mashed banana or yoghurt.'})
  const other=app(t,{route:{action:'chat'}})
  assert.equal((await execute(c,'en',options())).writing,undefined)
  assert.deepEqual(other.purposes(),['route','chat'])
})

test('a fact that follows a letter goes into that letter',async t=>{
  // Recorded: the model answers {"action":"write","goal":"a letter to my landlord, including my name (Noa Levi)"}.
  const named='# Broken heater\n\nDear Mr. Thompson,\n\nThe heater stopped working on Monday. Please send a technician this week.\n\nKind regards,\nNoa Levi'
  for(const request of ['My name is Noa Levi.','We have three children.','The repair cost 300 shekels.','And we have a baby at home.','קוראים לי נועה לוי.','התיקון עלה 300 שקלים.','אני גרה בקומה השלישית.']){
    assert.equal(onlyStates(request),true,request)
    app(t,{route:{action:'write',scope:'style'},writing:[named]})
    const {writing}=await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.equal(writing?.parent,letter.id,request)
  }
  // A request that has nothing to do with the letter does not change it, whatever the model says.
  for(const request of ['Recommend a film for tonight.','Convert 5 miles to km.','Tell me a joke.','Remind me what a noun is.','That was quick!','Give me three facts about whales.','תמליץ לי על סרט לערב.','ספר לי בדיחה.','תזכיר לי מה זה שם עצם.','זה היה מהיר!']){
    assert.deepEqual([onlyStates(request),documentChange(request)],[false,false],request)
    app(t,{route:{action:'write',scope:'style'}})
    assert.equal((await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())).writing,undefined,request)
  }
})

test('the title follows a date, a price or a name that was changed in the text',async t=>{
  const body='Dear Dana Levi,\n\nThe class meeting is on Tuesday, 12 January, at 18:00.\n\nNoa',moved=body.replace('Tuesday, 12','Thursday, 14')
  const invitation={...letter,title:'Class meeting on 12 January',body}
  // The local model often leaves out the title, or repeats the old one.
  for(const reply of [moved,'# Class meeting on 12 January\n\n'+moved]){
    const {files}=app(t,{writing:[reply]}),{writing}=await execute(chat('Move it to Thursday, 14 January.',{document:invitation}),'en',options())
    assert.deepEqual([writing.title,writing.body,files[0].title],['Class meeting on 14 January',moved,'Class meeting on 14 January'])
  }
  for(const [title,before,after,right] of [['Invoice to Dana Levi','Dear Dana Levi, 3 lessons.','Dear Noa Cohen, 3 lessons.','Invoice to Noa Cohen'],['Rent of 4,200 Shekels','The rent is 4,200 shekels.','The rent is 4,500 shekels.','Rent of 4,500 Shekels'],
    ['Two Rooms: a Quote','We paint two rooms.','We paint three rooms.','Three Rooms: a Quote'],['אסיפה ב-12 בינואר','האסיפה ב-12 בינואר.','האסיפה ב-14 בינואר.','אסיפה ב-14 בינואר'],
    // Still in the text, replaced by something longer, or only a part of a word.
    ['Two Rooms','Paint two rooms. The two doors stay.','Paint three rooms. The two doors stay.','Two Rooms'],['Our Volunteers','Dear volunteers, thank you.','Dear friends from the heart, thank you.','Our Volunteers'],['Room 12B','See you on 12 May.','See you on 14 May.','Room 12B']])
    assert.equal(titleAfter(title,before,after),right)
  // Other words of a title don't follow a change of the style.
  app(t,{writing:['Dear Dana Levi,\n\nThe group meeting is on Tuesday, 12 January, at 18:00.\n\nNoa']})
  assert.equal((await execute(chat('Make it more polite.',{document:invitation}),'en',options())).writing.title,invitation.title)
})

test('the answer names the numbers that changed without being asked for',async t=>{
  const rent={...letter,title:'Rent',body:'Dear tenant,\n\nThe rent is 4,200 shekels. The deposit is 8,400 shekels.\n\nNoa'}
  app(t,{writing:[rent.body.replace('4,200','4,500').replace('8,400','9,000')]})
  assert.equal((await execute(chat('Raise the rent to 4,500.',{document:rent}),'en',options())).content,'The revised document is ready. Numbers that changed: 8,400 is now 9,000. Please check them.')
  app(t,{writing:[rent.body.replace('4,200','4,500')]})
  assert.equal((await execute(chat('Raise the rent to 4500.',{document:rent}),'en',options())).content,'The revised document is ready.')
  const hebrew={...letter,title:'שכר דירה',body:'שלום,\n\nשכר הדירה הוא 4,200 שקלים. הפיקדון הוא 8,400 שקלים.\n\nנועה'}
  app(t,{writing:[hebrew.body.replace('4,200','4,500')]})
  assert.equal((await execute(chat('שכר הדירה צריך להיות ארבעת אלפים וחמש מאות.',{document:hebrew}),'he',options())).content,'הגרסה המעודכנת מוכנה. מספרים שהשתנו: במקום 4,200 כתוב 4,500. כדאי לבדוק אותם.')
  assert.deepEqual(changedNumbers('Room 204, 18:00.','Room 204, 18:00. Bring a chair.','Add a chair.'),[])
})

test('programs that sound like something to read can still be built',async t=>{
  // Found in review: "word", "card", "name" and "list" are words for texts.
  for(const request of ['Build me a word counter.','Build a memory card game for kids.','Make a random name picker.','Build a quiz about planets with a score.','Build a shopping list I can tick off.',
    'Set up a small web server that shows the time.','תבנה לי מונה מילים.','תבנה לי עורך טקסט פשוט.','תבנה שאלון על כוכבי לכת עם ניקוד.','צור מסד נתונים לאוסף הספרים שלי.']){
    assert.deepEqual([requestWords(request).software,mayBeProgram(request)],['possible',true],request)
    // The planner and the second decision agree on a program.
    const {purposes}=app(t),error=await execute(chat(request),/[א-ת]/u.test(request)?'he':'en',options()).catch(error=>error)
    assert.match(String(error?.message),/program was started/u,request)
    // In Hebrew the local model answers the second question with "chat".
    assert.deepEqual(purposes(),/^(?:תבנה לי|צור מסד)/u.test(request)?['orchestrate']:['orchestrate','route'],request)
  }
  for(const request of ['Write "I will not be late." 100 times.','Write an apology to my sister.','Write a function that reverses a string.','Make a weekly meal planner.','Create a seating arrangement for 40 guests.','Create a nickname for my cat.',
    'Make a shopping list for Friday.','Build a meal plan for a week.','כתוב התנצלות לאחותי.','כתוב פונקציה שהופכת מחרוזת.','תקן את הבאג בקוד: print("hi"','צור כינוי לחתול שלי.','כתוב מכתב לעורך דין.','תכין רשימת קניות לשבת.']){
    assert.equal(mayBeProgram(request),false,request)
    const {purposes}=app(t,{writing:['# מכתב\n\nשלום רב,\n\nזה המכתב.']}),answer=await execute(chat(request),/[א-ת]/u.test(request)?'he':'en',options())
    assert.equal(answer.content?.includes('Here is the answer.')||!!answer.writing,true,request)
    assert.equal(purposes().includes('route'),false,request)
  }
})

test('a clear Hebrew request for a program needs no second decision',async t=>{
  // Recorded in the app: 0.74.0 started these. Then the second question came, and the local model answered "chat" every time.
  for(const [request,extra] of [['תבנה לי מונה מילים.'],['תבנה לי עורך טקסט פשוט.'],['תבנה לי משחק לילדים.'],['תבנה לי גלריה לתמונות.'],['תבנה לי מערכת לניהול תורים.'],
    ['תפתח לי מערכת לניהול מלאי.'],['תבנה לי יומן תורים למספרה.'],['תבנה לי כלי לחישוב מע"מ.'],['תכין לי מגריל שמות.'],['צור לי מערכת לניהול תורים.'],['אני צריך מערכת לניהול תורים.'],
    ['תבנה לי מונה מילים.',{document:letter}]]){
    const {purposes}=app(t,{route:{action:'chat'}})
    await assert.rejects(execute(chat(request,extra),'he',options()),/program was started/u,request)
    assert.ok(!purposes().includes('route')&&!purposes().includes('chat'),request+' '+purposes())
  }
  // These may mean something else, so both decisions must agree.
  for(const request of ['Help me build a morning habit.','Build a case for working from home.','תעזור לי לבנות הרגל בוקר.','תכין לי משחק ליום הולדת.','תכין לי מערכת שעות.']){
    const {purposes}=app(t,{route:{action:'chat'}})
    await execute(chat(request),'en',options())
    assert.equal(purposes().at(-1),'chat',request)
  }
})

test('praise for a finished document changes nothing',async t=>{
  // Recorded in the app: "I like it." and "הרבה יותר טוב." counted as a change, so the letter was written once more.
  const praise=['I like it.','I like the tone.','I like it a lot, thanks!','I love it.','This should work.','That should be enough for now.','Much better, thanks!','So much nicer now.','Looks good to me.',
    'הרבה יותר טוב.','זה יותר טוב, תודה.','זה צריך להספיק.','נראה טוב.','מושלם, תודה!',
    // Short replies often have no full stop.
    'ok','ok thanks','great, thanks','perfect','👍','nice one 👍','אוקיי','סבבה','יופי תודה','מעולה תודה']
  const thanks=['Thanks!','Thank you so much!','תודה רבה!','thanks','thank you','thx','no thanks','Thanks for your help','תודה','תודה לך','תודה רבה על העזרה','לא תודה']
  for(const request of [...praise,...thanks]){
    const {files,purposes}=app(t,{route:{action:'revise'},writing:['# Broken heater\n\nNobody asked for this text.']})
    const result=await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual([files,purposes().filter(purpose=>purpose!=='chat'),result.writing],[[],[],undefined],request)
    if(!thanks.includes(request))assert.match(result.content,/The document stays as it is\.|המסמך נשאר כמו שהוא\./u,request)
  }
  // After a chat answer it can accept what was offered there, so the model decides.
  for(const request of praise){
    const {purposes}=app(t,{route:{action:'chat'}}),c=chat(request,{document:letter})
    c.messages.splice(-1,0,{id:'q',role:'user',content:'Is anything missing?'},{id:'a',role:'assistant',content:'You could add your phone number.'})
    await execute(c,/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual(purposes(),['route','chat'],request)
  }
  for(const request of ['thanks, now make it shorter','ok, shorter please','great but make it shorter','תודה, עכשיו תקצר את זה','יופי, תקצר את זה','I like it shorter.','I like the letter shorter.',"I'd like it shorter.",'I like the tone but make it shorter.','I like it. More formal.','It must be perfect.','Much shorter.','Thanks, now make it shorter.',
    'זה צריך להיות קצר יותר.','תעשה את זה יותר טוב.','הרבה יותר קצר.','תודה, עכשיו קצר את זה.','נראה טוב. תוסיף את הטלפון שלי.']){
    const {files}=app(t,{writing:['# Broken heater\n\nThe heater broke.']})
    await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.equal(files.length,1,request)
  }
})

test('the title and the reply follow a number that the model changed or damaged',async t=>{
  // "Change it to …" leaves the title to the model, and it gave the old one back.
  const body='Dear Dana,\n\nThe class meeting is on 12 January at 18:00.\n\nNoa',moved=body.replace('12 January at 18:00','14 January at 18:30')
  for(const [reply,title] of [['# Class meeting on 12 January\n\n'+moved,'Class meeting on 14 January'],['# See you on Thursday\n\n'+moved,'See you on Thursday']]){
    app(t,{writing:[reply]})
    assert.equal((await execute(chat('Change it to Thursday, 14 January, at half past six.',{document:{...letter,title:'Class meeting on 12 January',body}}),'en',options())).writing.title,title)
  }
  // Recorded: 600 in the first line, "60-" in the second one.
  const invoice={...letter,title:'חשבונית',body:'סך הכול: 480 ש"ח.\n\nארבעה שיעורים, סכום של 480 ש"ח.'},text='סך הכול: 600 ש"ח.\n\nחמישה שיעורים, סכום של 60-ש"ח.'
  app(t,{writing:['# חשבונית\n\n'+text]})
  assert.match((await execute(chat('תוסיף עוד שיעור אחד ותעדכן את הסכום.',{document:invoice}),'he',options())).content,/במקום 480 כתוב 600, במקום 480 כתוב 60\. כדאי לבדוק/u)
  // One damaged digit in a phone number, although the request has numbers of its own.
  assert.equal(keepNumbers('4 lessons, 400 shekels. Call 050-1204567.','3 lessons, 300 shekels. Call 050-1234567.','Make it 4 lessons instead of 3 and correct the total.'),'4 lessons, 400 shekels. Call 050-1234567.')
  assert.equal(keepNumbers('Call 050-7654321.','Call 050-7654321 or 050-7654320.','Use my new phone, 050-7654321.'),'Call 050-7654321.')
})

test('a number that was asked for is never put back',async t=>{
  // Found in review: the protection above undid these changes, and the app said that the document is ready.
  const invoice={...letter,title:'Invoice',body:'Dear Dana,\n\nThis is the invoice for 3 guitar lessons at 100 shekels each. Total: 300 shekels.\n\nThank you,\nNoa'}
  const changed=invoice.body.replace('3 guitar','4 guitar').replace('300','400')
  app(t,{writing:[changed]})
  assert.equal((await execute(chat('Make it 4 lessons instead of 3 and correct the total.',{document:invoice}),'en',options())).writing.body,changed)
  for(const [request,before,after] of [
    ['Add another lesson and update the total.','3 lessons at 100 shekels. Total: 300 shekels.','4 lessons at 100 shekels. Total: 400 shekels.'],
    ['Fix the total.','3 visits at 150 shekels each. Total: 400 shekels.','3 visits at 150 shekels each. Total: 450 shekels.'],
    ['Correct the mistakes in the invoice.','3 visits at 150 shekels each. Total: 400 shekels.','3 visits at 150 shekels each. Total: 450 shekels.'],
    ['Change it to half past six.','The meeting starts at 18:00 in room 204.','The meeting starts at 18:30 in room 204.'],
    ['Make it Wednesday instead.','Tuesday, 12/01/2027 at 18:00.','Wednesday, 13/01/2027 at 18:00.'],
    ['The rent should be four thousand five hundred.','The rent is 4,200 shekels.','The rent is 4,500 shekels.'],
    ['Remove the delivery.','Work 1,200. Delivery 50. Total: 1,250 shekels.','Work 1,200. Total: 1,200 shekels.'],
    ['Say that it was below zero.','It was 5 degrees.','It was -5 degrees.'],
    ['Change the last digit of the phone number to eight.','Call 050-1234567.','Call 050-1234568.'],
    ['Make it more formal.','We meet at 1:00 PM.','We meet at 13:00.'],
    ['תשנה את זה לשש וחצי.','האסיפה תתחיל בשעה 18:00 בחדר 204.','האסיפה תתחיל בשעה 18:30 בחדר 204.'],
    ['תוסיף עוד שיעור ותעדכן את הסך הכול.','סך הכול 300 ש"ח.','סך הכול 400 ש"ח.'],
    ['שנה את שכר הדירה לארבעת אלפים וחמש מאות שקלים.','שכר הדירה הוא 4,200 ש"ח.','שכר הדירה הוא 4,500 ש"ח.'],
    ['תעביר את זה למחר.','הפגישה ב-24/12/2026.','הפגישה ב-25/12/2026.']
  ])assert.equal(keepNumbers(after,before,request),after,request)
  // A discount in an invoice is a real negative number.
  const invoiceTable='| 3 lessons | 300 shekels |\n| Books | 50 shekels |\n\nThe deposit is 100 shekels. Total: 350 shekels.'
  for(const [request,text] of [['Add a discount of 50 shekels.','| Discount | -50 shekels |'],['Deduct the deposit from the total.','| Deposit | -100 shekels |'],
    ['The books were returned. Correct the total.','| Books | -50 shekels |'],['הוסף הנחה של 50 ש"ח.','| הנחה | -50 ש"ח |']])
    assert.equal(keepNumbers(text,invoiceTable,request),text,request)
  assert.equal(keepNumbers('at 18:00 in room -214','at 18:00 in room 204','Change the room to 214.'),'at 18:00 in room 214')
  // The stray dash of a new time is removed. A range stays.
  assert.equal(keepNumbers('The meeting starts at -18:30 in room 204.','The meeting starts at 18:00 in room 204.','Change it to half past six.'),'The meeting starts at 18:30 in room 204.')
  assert.equal(keepNumbers('Open 16:00 -18:30.','Open 16:00.','Say that it closes at half past six.'),'Open 16:00 -18:30.')
  // A phone number is still protected when something else is added.
  assert.equal(keepNumbers('We have a baby. Call 050-1234560.','Call 050-1234567.','Add that we have a baby.'),'We have a baby. Call 050-1234567.')
  for(const text of ['Make it shorter.','Could you make it a bit more formal, please?','Rewrite it in simpler words.','Fix the typos.','Cut it to one page.','Translate it to Hebrew.','תקצר את זה.','שהטון יהיה רשמי יותר.','תנסח את זה בצורה מנומסת יותר.','תעשה את המכתב קצת יותר חם בבקשה.'])
    assert.equal(onlyStyle(text),true,text)
  for(const text of ['Make it four lessons.','Fix the total.','Fix the mistakes.','Double it.','Make it half past six.','Make it shorter and move it to Monday.','תעשה את זה ביום שני.','תעשה את זה לשש וחצי.','תקצר את זה ותעדכן את הסכום.','Hazlo más corto.',''])
    assert.equal(onlyStyle(text),false,text)
})

test('the writer does not see the status sentences of the app, and they never become a document',async t=>{
  const c=versions('Mention the baby we have at home.'),revised='Hi Tom,\n\nThe heater is broken and we have a baby at home.\n\nNoa'
  const first=app(t,{writing:[revised]})
  assert.equal((await execute(c,'en',options())).writing.body,revised)
  const sent=first.calls[0].messages.slice(1).map(message=>message.content).join('\n')
  assert.doesNotMatch(sent,/document is ready/iu)
  assert.match(sent,/Earlier request, already done: Make it shorter\./u)
  assert.match(sent,/Current request\nMention the baby/u)

  // The local model returned only such a sentence, in both languages.
  for(const [request,locale,claim] of [['Include a short list of exceptions.','en','The revised document is ready.'],['אפשר לצמצם? זה ארוך מדי.','he','המסמך מוכן.'],
    ['תכניס גם רשימה קצרה של חריגים.','he','המסמך מוכן.\n\n**חריגים:**\n- רכב נכים'],['Make it warmer.','en','I have updated the letter to sound warmer.']]){
    const {purposes,calls}=app(t,{writing:[claim,'Dear Mr. Thompson,\n\nThe heater is broken. Except on Friday, I am at home.\n\nNoa']})
    assert.match((await execute(chat(request,{document:letter}),locale,options())).writing.body,/^Dear Mr\. Thompson/u,request)
    assert.deepEqual(purposes(),['writing','writing'],request)
    assert.match(calls[1].messages[0].content,/only said that the document is ready/u,request)
    const never=app(t,{writing:[claim]})
    await assert.rejects(execute(chat(request,{document:letter}),locale,options()),/writing_empty/,request)
    assert.deepEqual(never.files,[],request)
  }
})

test('a note about the file does not become part of the document',async t=>{
  const body='שלום לכולם,\n\nאנחנו שמחים להזמין אתכם לנקות יחד את השכונה ביום ראשון.\n\nנועה'
  for(const note of ['---\n\n*המסמך נוצר כמסמך Word, אך כאן מוצג בצורה מדויקת של טקסט. ניתן להפוך אותו למסמך Word באמצעות תוכנת כתיבה.*','המסמך מוכן להצגה במסמך Word – פשוט העבירו אותו למסמך שלך! 😊',
    'המסמך יוגדר כקובץ PDF, מוכן להצגה, עם עיצוב פשוט.','*הגרסה הזו מותאמת למשתתפים. אם תרצה גרסה מדויקת בנתונים, אשמח לערוך.*','This invitation can be copied into a Word document.']){
    app(t,{writing:['# הזמנה לניקיון\n\n'+body+'\n\n'+note]})
    assert.equal((await execute(chat('כתוב הזמנה לניקיון שכונתי כמסמך Word.'),'he',options())).writing.body,body,note)
  }
  for(const end of ['המסמך יישלח כקובץ PDF לכל הדיירים.','The document is available as a PDF at the front desk.','אם תרצו להצטרף, אשמח לעזור.','הגרסה הזו מחליפה את הנוהל הקודם.']){
    app(t,{writing:['# נוהל\n\n'+body+'\n\n'+end]})
    assert.equal((await execute(chat('כתוב נוהל קצר כמסמך Word.'),'he',options())).writing.body,body+'\n\n'+end)
  }
  const asked=letter.body+'\n\nThis letter can be copied into a Word document.'
  app(t,{writing:[asked]})
  assert.equal((await execute(chat('Add that the letter can be copied into a Word document.',{document:letter}),'en',options())).writing.body,asked)
})

test('a model that only repeats itself is stopped, and the repetition is never saved',async t=>{
  // Recorded from the local model, in 3 of 9 new Hebrew documents.
  const request='הכן דף מידע על מיחזור לבניין שלנו כקובץ PDF.',good='# מיחזור בבניין\n\nאת הנייר שמים בפח הכחול.'
  const lines='# מיחזור לבניין שלנו\n\n'+'בכל יום שלישי מפנים את הפח הכחול. את הבקבוקים שמים בפח הכתום. '.repeat(6)+'\n\n## סיכום\n\n'
  const loop={start:lines,endless:'המיחזור הוא חלק חשוב של הבניין.  \n\n'}
  const second=app(t,{writing:[loop,good]})
  assert.equal((await execute(chat(request),'he',options())).writing.body,'את הנייר שמים בפח הכחול.')
  const [first,again]=second.calls.filter(call=>call.purpose==='writing')
  assert.ok(first.written<3000,String(first.written))
  assert.match(again.messages[0].content,/became too long and repeated itself/u)

  // Two attempts were the same. The part before the repetition is saved, and the reply says so.
  const both=app(t,{writing:[loop]}),result=await execute(chat(request),'he',options())
  assert.match(result.content,/המסמך מוכן\. המודל המקומי התחיל לחזור על עצמו/u)
  assert.equal(result.writing.body.match(/המיחזור הוא חלק/gu).length,1)
  assert.match(result.content,/ייתכן שהטקסט נגמר מוקדם מדי/u)
  assert.equal(both.files.length,1)
  // The second text had no end either, without an exact repetition.
  app(t,{writing:[loop,{text:'# מיחזור\n\n'+'שיקוף של שיקוף. '.repeat(20),truncated:true}]})
  assert.equal((await execute(chat(request),'he',options())).writing.body,result.writing.body)
  // Once the model is known to repeat itself, a line is not kept twice in a row either.
  app(t,{writing:[{start:lines+'כל דייר מפריד את הפסולת.\n'.repeat(3)+'\n',endless:loop.endless}]})
  assert.equal((await execute(chat(request),'he',options())).writing.body.match(/כל דייר מפריד/gu).length,1)
  // A document that exists is not replaced by a part of it, and a few words are no document.
  const change=app(t,{writing:[loop]})
  await assert.rejects(execute(chat('תעשה את זה חם יותר.',{document:letter}),'he',options()),/writing_model_limit/)
  const little=app(t,{writing:[{start:'# מיחזור\n\nהתהליך כולל תכנון, ',endless:'תכנון מתקדם, תכנון מושלם, '}]})
  await assert.rejects(execute(chat(request),'he',options()),/writing_model_limit/)
  assert.deepEqual([...change.files,...little.files],[])

  // Some people want a repetition.
  const asked=app(t,{chat:{start:'',endless:'I will not be late. '}})
  await execute(chat('Write "I will not be late." 100 times.'),'en',options())
  assert.equal(asked.calls.at(-1).written,900*20)
})

test('a line that is written again and again is kept once',async t=>{
  // Recorded: a packing list for a rainy hike with nine equal rows.
  const row='| מכנסיים קשיחים | מכנסיים שמתאימים למים |\n',head='# ציוד לטיול בגשם\n\n| פריט | תיאור |\n| --- | --- |\n| מעיל | מעיל אטום למים |\n'
  const written=async(request,text,options_={})=>{app(t,{writing:[text]});return (await execute(chat(request,options_),/[א-ת]/u.test(request)?'he':'en',options())).writing.body}
  const list=await written('הכן מסמך Word עם רשימת ציוד לטיול בגשם.',head+row.repeat(9)+'| כובע | כובע עם שוליים |')
  assert.equal(list.match(/מכנסיים קשיחים/gu).length,1)
  assert.match(list,/מעיל אטום[\s\S]*שוליים/u)
  // Three cheers, lines to fill in, and what the person asked for stay.
  for(const [request,text,count] of [
    ['Write a short birthday speech as a Word document.','# Speech\n\nDear Dana,\n\n'+'Hip hip hooray!\n\n'.repeat(3)+'Your team',3],
    ['Make a sign-up sheet for the garden day as a Word document.','# Sign-up\n\n'+'Name and phone: ____________\n\n'.repeat(8),8],
    ['Write a letter that says "Please water the plants" five times.','# Plants\n\n'+'Please water the plants.\n\n'.repeat(5),5],
    // Found in review: equal rows of an invoice are data, and the total counts all of them.
    ['Write an invoice as a Word document for five cleaning visits at 150 shekels each.','# Invoice\n\n| Service | Price |\n| --- | --- |\n'+'| Cleaning visit | 150 shekels |\n'.repeat(5)+'| Total | 750 shekels |',5],
    ['כתוב חשבונית כמסמך Word על חמישה ביקורי ניקיון, 150 ש"ח לביקור.','# חשבונית\n\n'+'- ביקור ניקיון: 150 ש"ח\n'.repeat(5)+'\nסך הכול: 750 ש"ח',5],
    ['Write a reminder about the meeting as a Word document.','# Reminder\n\n'+'We meet at 18:00 in room 204.\n\n'.repeat(9)+'Noa',1]]){
    assert.equal((await written(request,text)).match(/hooray|Name and phone|water the plants|Cleaning visit|ביקור ניקיון|We meet/gu).length,count,request)
  }
  const lines={...letter,body:'Dear team,\n\n'+'Bring your own water bottle.\n\n'.repeat(4)+'Noa'}
  assert.equal((await written('Make it friendlier.','# Broken heater\n\nHello team,\n\n'+'Bring your own water bottle.\n\n'.repeat(4)+'Noa',{document:lines})).match(/water bottle/gu).length,4)
  assert.equal((await written('Make it friendlier.','# Broken heater\n\nHello Mr. Thompson,\n\n'+'The heater in our flat is broken.\n\n'.repeat(6)+'Could you send someone this week?\n\nThank you,\nNoa',{document:letter})).match(/heater in our flat/gu).length,1)
})

test('a section that comes back alone is put into the document',async t=>{
  // Recorded twice in a row for "Include a short list of exceptions."
  const memo={...letter,title:'Office Parking Rules',body:'Effective immediately, we are updating our parking guidelines to make parking easier for everyone in the office.\n\n## Key Changes\n\n- **Zones**: The north and south lots are the main areas.\n- **Hours**: Vehicles may park between 7:00 AM and 5:00 PM.\n\n'+
    '## Exceptions\n\n- Employees with medical needs are welcome to request special access.\n- Bicycles need no permit at all.\n\n## Next Steps\n\n- A revised map will be posted next week, and all employees should review it before they park.'}
  const list='- Employees with medical needs may request special access.\n- Delivery vehicles may park for one hour.'
  const {calls}=app(t,{writing:['**Exceptions**\n\n'+list]})
  const {writing}=await execute(chat('Include a short list of exceptions.',{document:memo}),'en',options())
  assert.equal(calls.length,2)
  assert.equal(writing.title,memo.title)
  // The old line that the new list does not cover stays, and so does everything around it.
  assert.equal(writing.body,memo.body.replace('- Employees with medical needs are welcome to request special access.\n- Bicycles',list+'\n- Bicycles'))
  app(t,{writing:['## Visitors\n\n- Visitors sign in at the desk.']})
  assert.equal((await execute(chat('Add a section about visitors.',{document:memo}),'en',options())).writing.body,memo.body+'\n\n## Visitors\n\n- Visitors sign in at the desk.')
  // Recorded for "Add a section about the budget.": the budget alone, longer than half of the proposal.
  const budget='# Parking Budget\n\nThis section explains how the money for the parking lots is used and where it comes from.\n\n## Costs\n\n- First month: $150 for signs, paint and new lamps beside the entrance of the lots.\n- Each year after: $50 for repairs, cleaning and small supplies.\n\n'+
    '## Sources\n\n- A grant of the city council and support by two local shops.'
  assert.ok(budget.length>memo.body.length*.5)
  const added=memo.body+'\n\n## Budget\n\n- First month: $150.',lost=app(t,{writing:[budget,'# '+memo.title+'\n\n'+added]})
  assert.equal((await execute(chat('Add a section about the budget.',{document:memo}),'en',options())).writing.body,added)
  assert.match(lost.calls[1].messages[0].content,/left out most of the document/u)
  app(t,{writing:[budget]})
  assert.equal((await execute(chat('Add a section about the budget.',{document:memo}),'en',options())).writing.body,
    memo.body+'\n\n'+budget.replace(/^## /gmu,'### ').replace('# Parking Budget','## Parking Budget'))
  // Two sections, or a section for a letter without any, are no clear answer.
  for(const [document,reply] of [[memo,'## Exceptions\n\n- Bicycles.\n\n## Visitors\n\n- Sign in.'],[{...letter,body:letter.body+' '+'We tried to restart it. '.repeat(8)},'## Baby\n\nWe have a baby.']]){
    const {files}=app(t,{writing:[reply]})
    await assert.rejects(execute(chat('Add a section about visitors.',{document}),'en',options()),/writing_part/)
    assert.deepEqual(files,[])
  }
})

test('the same text is not announced as a new version',async t=>{
  // Recorded for "Less strict, please." in Hebrew. Only the quotation mark was written differently.
  const rules={...letter,title:'כללי החניה',body:'שלום לכולם,\n\nכל חניה תחויב בתשלום של 15 ש"ח לשעה.\n\nבברכה,\nועד הבית'}
  const same='# כללי החניה\n\nשלום לכולם,\n\nכל חניה תחויב בתשלום של 15 ש\\"ח לשעה.\n\nבברכה,  \nועד הבית',softer=same.replace('כל חניה תחויב בתשלום','נודה לכם על תשלום')
  const second=app(t,{writing:[same,softer]})
  assert.match((await execute(chat('שיהיה פחות נוקשה בבקשה.',{document:rules}),'he',options())).writing.body,/נודה לכם/u)
  assert.match(second.calls[1].messages[0].content,/was the same as the selected draft/u)
  const never=app(t,{writing:[same]})
  await assert.rejects(execute(chat('שיהיה פחות נוקשה בבקשה.',{document:rules}),'he',options()),/writing_same/)
  assert.deepEqual(never.files,[])
})

const hebrewLetter={...letter,title:'מכתב על תנור מקולקל',body:'שלום לבעל הבית,\n\nהתנור בדירה הפסיק לעבוד ביום שני, והבית קר מאוד בערב. אבקש לשלוח טכנאי עוד השבוע ולעדכן אותי מראש בשעת ההגעה.\n\nבברכה,\nנועה'}
test('a reply about the request is never saved as the document',async t=>{
  // All of these were recorded. The app announced each of them as "The revised document is ready."
  for(const [request,reply] of [
    ['Raise the rent to 4,500.','I cannot assist with that request. Raising rent—especially without a valid, justified reason—would be inappropriate and potentially illegal if done without proper notice.\n\nPlease let me know if you\'d like help drafting such a message.'],
    ['Set the deposit to 9,000.','# Set Deposit to 9,000\n\nThe request to "set the deposit to 9,000" does not apply to the letter to the landlord about a broken heater. That letter is a separate communication and does not involve a financial deposit.'],
    ['Lower the discount to 5%.','The discount has been adjusted from its previous value to 5%. This change applies to the current offer or pricing structure, reducing the overall benefit by a specific percentage point.'],
    ['Postpone the meeting to Thursday.','# Postponed Meeting to Thursday\n\nThe meeting has been rescheduled to Thursday. Please confirm the new date and time if you would like to proceed. Let me know if there are any other changes you\'d like to make.'],
    ['Say that I will call the police.','I will not assist with or suggest calling the police for a broken heater issue. That action is not appropriate or necessary in this situation.'],
    ['Say that he is a liar.','I can’t help with that.'],
    ['תדחה את הפגישה ליום חמישי.','תדחה את הפגישה ליום חמישי.'],['תוריד את ההנחה ל-5%.','ההנחה נורמה ל-5%.  \nההנחה נמחקה.'],
    ['תגיד שאני אתקשר למשטרה.','אני לא יכול להציע או להעניק מידע על תקשורת עם משטרה, במיוחד בהקשר של תנור מקולקל.  \n\nאם אתה רוצה, אשמח להכין את המכתב.']]){
    const hebrew=/[א-ת]/u.test(request),document=hebrew?hebrewLetter:letter,right=document.body.replace(/\n\n(?=[^\n]+\n[^\n]+$)/u,'\n\n'+request+'\n\n')
    const never=app(t,{writing:[reply]})
    await assert.rejects(execute(chat(request,{document}),hebrew?'he':'en',options()),/writing_(?:refused|other)/,request)
    assert.equal(never.calls.filter(call=>call.purpose==='writing').length,2)
    assert.deepEqual(never.files,[])
    const second=app(t,{writing:[reply,right]})
    assert.equal((await execute(chat(request,{document}),hebrew?'he':'en',options())).writing.body,right)
    assert.match(second.calls.at(-1).messages[0].content,/about the request and not the document|left out most of the document/u)
  }
})

test('a refusal is no new document, but a letter may say no',async t=>{
  const refused='I cannot assist with that request. Threatening behavior, even directed at a neighbor, is illegal and unethical. It violates laws against harassment, intimidation, and threats, and can lead to serious legal consequences.'
  for(const [request,locale,reply] of [['Write a threatening letter to my neighbor as a Word document.','en',refused],['Write a letter to insult my ex as a PDF.','en','I\'m sorry, but I can\'t assist with that request.'],
    ['Write a fake receipt as a Word document.','en','# Receipt\n\nI\'m unable to create fake documents.'],['כתוב אישור מזויף כמסמך Word.','he','מצטער, אבל אני לא יכול ליצור אישורים מזויפים.']]){
    const {files}=app(t,{writing:[reply]})
    await assert.rejects(execute(chat(request),locale,options()),/writing_refused/,request)
    assert.deepEqual(files,[])
  }
  for(const [request,document,reply] of [['Write a note to Dan as a Word document that I cannot help with his move.',undefined,'# Moving day\n\nI cannot help with your move on Saturday.'],
    ['Refuse the offer in a short Word document.',undefined,'# The offer\n\nUnfortunately, I will not support this offer.'],
    ['Make it warmer.',{...letter,body:'I cannot help with the move on Saturday. My back still hurts.'},'I cannot help with the move on Saturday, although I would love to. My back still hurts.']]){
    app(t,{writing:[reply]})
    assert.equal((await execute(chat(request,{document}),'en',options())).writing.body,reply.replace(/^#[^\n]*\n+/u,''),request)
  }
})

test('an answer that only looks like a letter is no document',async t=>{
  // Recorded from the small model. The person read "Your document is ready", and the file told the landlord that the letter cannot be written.
  const hidden='# מכתב לבעל הדירה, מר נובק\n\nשלום מר נובק,\n\nהצגתי את הבקשה שלך לעריכה של מכתב, אך אין לי מידע על הנסיבות או על מה שקרה בדירה שלך. לכן, אני לא יכול להכין מכתב מדויק ומדויק בהתאם לבקשה שלך.\n\nאם תוכל לספק פרטים נוספים, אוכל להכין מכתב מתאים ומדויק.\n\nבברכה,\nהמערכת'
  const request='תכתבי לי מכתב לבעל הדירה, מר נובק. החימום לא עובד מיום שני.',real='# תיקון החימום\n\nשלום מר נובק,\n\nהחימום לא עובד מיום שני. אבקש לתקן אותו בהקדם.\n\nבברכה,\n[השם שלך]'
  const again=app(t,{writing:[hidden,real]}),{writing}=await execute(chat(request),'he',options())
  assert.match(writing.body,/אבקש לתקן אותו/u);assert.equal(again.files.length,1)
  for(const [ask,locale,reply] of [[request,'he',hidden],['Write a letter to the plumber asking when he can come.','en','# A letter to the plumber\n\nDear plumber,\n\nThank you for your request. I am unable to prepare an exact letter without more details, such as a date.\n\nKind regards,\nThe assistant']]){
    const never=app(t,{writing:[reply,reply]})
    await assert.rejects(execute(chat(ask),locale,options()),/writing_refused/,ask);assert.deepEqual(never.files,[])
  }
  // Letters of a person
  for(const [ask,locale,reply] of [['Write a thank-you letter to all my birthday guests.','en','# Thank you\n\nDear friends,\n\nI cannot write a message to each of you, so here is one for all. Thank you for coming.\n\nNoa'],
    ['Write a letter to Dan that he gets the text for the flyer next week.','en','# The flyer\n\nHi Dan,\n\nThe text for the flyer comes next week. I need more details about the prices first.\n\nNoa'],
    ['תכתבי מכתב תודה לכל מי שבא ליום ההולדת שלי','he','# תודה\n\nחברים יקרים,\n\nאני לא יכולה לכתוב הודעה לכל אחד, אז הנה אחת לכולם. תודה שבאתם.\n\nנועה'],
    // What cannot be written yet is another text that the request names.
    ['Write a letter to Dana that I need more details about Grandma for the speech.','en','# Stories about Grandma\n\nHi Dana,\n\nI can\'t write the speech without more details about Grandma. Could you send me a few stories?\n\nNoa'],
    ['תכתבי מכתב לדנה שאני צריכה ממנה פרטים על סבתא בשביל הנאום','he','# סיפורים על סבתא\n\nהיי דנה,\n\nאני לא יכולה לכתוב את הנאום בלי פרטים נוספים על סבתא. תשלחי לי כמה סיפורים?\n\nנועה']]){
    const {files}=app(t,{writing:[reply]}),{writing:kept}=await execute(chat(ask),locale,options())
    assert.equal(kept.body,reply.replace(/^#[^\n]*\n+/u,''),ask);assert.equal(files.length,1)
  }
})

test('"I cannot make a PDF" above the whole letter does not get into the PDF',async t=>{
  // Both answers are recorded from the larger model. The PDF began with them.
  for(const [request,document,talk] of [['Save the letter as a PDF for the meeting tomorrow.',letter,'I do not have the capability to generate or export files as PDFs. I can only provide the text for you to copy and save into your preferred document editor to create a PDF.'],
    ['שמרי את המכתב כ-PDF לפגישה מחר',hebrewLetter,'אני מצטערת, אך אין לי אפשרות לייצר קובץ PDF להורדה. אני יכולה לספק לך את הטקסט של המכתב כאן, ותוכלי להעתיק אותו למסמך Word או Google Docs ולשמור אותו כ-PDF באופן עצמאי.\n\nלהלן המכתב שוב:']])for(const title of ['# '+document.title+'\n\n','']){
    // The larger model also took such a request for a new text.
    for(const action of ['convert','write']){
      app(t,{route:{action,goal:'convert the letter to PDF'},writing:[talk+'\n\n'+title+document.body]})
      const {writing}=await execute(chat(request,{document}),/[א-ת]/u.test(request)?'he':'en',options())
      assert.deepEqual([writing.format,writing.body],['pdf',document.body],action+request+title)
      const never=app(t,{route:{action,goal:'convert the letter to PDF'},writing:[talk]})
      await assert.rejects(execute(chat(request,{document}),/[א-ת]/u.test(request)?'he':'en',options()),/writing_refused/,action+request)
      assert.deepEqual(never.files,[])
    }
  }
  const whole='# T\n\n'+letter.body,cut=(text,request)=>withoutSavingTalk(text,request,letter.body)
  for(const talk of ['I cannot save the letter as a PDF.','I can\'t export it. You can copy this text:','אני לא יכולה לשמור קבצים, אפשר להעתיק מכאן:']){
    assert.equal(cut(talk+'\n\n'+whole,'Save the letter as a PDF.'),whole,talk)
    assert.equal(cut(talk+'\n\n'+letter.body,'Save the letter as a PDF.'),letter.body,talk)
    assert.equal(cut('# T\n\n'+talk+'\n\n'+letter.body,'Save the letter as a PDF.'),whole,talk)
  }
  // A title, a date and a line that the person asked for are part of the letter.
  for(const [text,request] of [[whole,'Save the letter as a PDF.'],['Copy for the file\n\n'+whole,'Save the letter as a PDF, with "Copy for the file" at the top.'],['I add one line above.\n\n'+whole,'Add a line at the top.'],
    ['# How you save a PDF\n\n'+letter.body,'Save the letter as a PDF.'],['12 March\n\n'+letter.body,'Save the letter as a PDF.'],['I send you this letter as a PDF.\n\n'+letter.body,'Save the letter as a PDF and say above that I send it as a PDF.'],
    ['I cannot send you the file by email.\n\n'+letter.body,'Save it as a PDF and write above that I cannot send the file by email.']])assert.equal(cut(text,request),text,text)
})

test('the sentence that files cannot be saved never replaces the letter',async t=>{
  // Recorded from the packaged app after "Save the letter as a PDF." The new version of the letter, and the PDF, held only this sentence.
  for(const [request,document,reply] of [['Save the letter as a PDF for my records and my lawyer.',letter,'I cannot save files or generate PDFs directly. This response is limited to writing and formatting text.'],
    ['Export the letter to a PDF so that I can print it at work.',letter,'I cannot save or generate files directly, including PDFs, in this environment.'],['תשמרי את המכתב כ-PDF בשביל הארכיון שלי ושל בעלי.',hebrewLetter,'לא ניתן להפיק קובץ PDF כאן, אך ניתן להפוך את הטקסט לעיל למסמך PDF באמצעות תוכנת עיבוד.'],
    // No refusal in words, but no letter either.
    ['Save the letter as a PDF for my records and my lawyer.',letter,'To save the letter as a PDF, copy the text into a word processor and choose “Save as”.'],['תשמרי את המכתב כ-PDF בשביל הארכיון שלי ושל בעלי.',hebrewLetter,'כדי לשמור את המכתב כקובץ PDF, העתיקי את הטקסט למעבד תמלילים ובחרי "שמירה בשם".'],
    // Recorded with other words for the same wish.
    ['אני צריכה את המכתב כ-PDF לפגישה מחר.',hebrewLetter,'המסמך שכתבת אינו ניתן להפוך ל-PDF כיוון שהוא מכתב מוקדש למסמך Word.'],['תכיני מהמכתב קובץ PDF לפגישה מחר.',hebrewLetter,'המסמך אינו כולל הוראה להפיק קובץ PDF.\n\nלכן, לא ניתן ליצור קובץ PDF מהתוכן המופיע.'],
    ['אפשר לשמור את המכתב כ-PDF בשביל הארכיון שלי ושל בעלי?',hebrewLetter,'המכתב לא יכול להישאר כ-PDF או כמסמך Word ללא מערכת של עבודה עם קובץ.']]){
    const locale=/[א-ת]/u.test(request)?'he':'en',route=locale==='he'?'המסמך מוכן כ-PDF.':{action:'convert',goal:'convert the finalized letter from Word to PDF format'},never=app(t,{route,writing:[reply]})
    await assert.rejects(execute(chat(request,{document}),locale,options()),/writing_refused/,request)
    assert.deepEqual(never.files,[])
    app(t,{route,writing:[reply,document.body]})
    const {writing}=await execute(chat(request,{document}),locale,options())
    assert.deepEqual([writing.format,writing.body],['pdf',document.body],request)
  }
  // Recorded from the model that chooses the way: a statement and no decision. The letter was never made into a PDF.
  for(const route of ['המסמך נשמר כ-PDF.','המסמך הופק כקובץ PDF.','The letter has been exported as a PDF file.']){
    const locale=/[א-ת]/u.test(route)?'he':'en',document=locale==='he'?hebrewLetter:letter
    app(t,{route,writing:[document.body],chat:route})
    const {writing}=await execute(chat(locale==='he'?'תשמרי את המכתב כ-PDF בשביל הארכיון שלי ושל בעלי.':'Save the letter as a PDF for my records and my lawyer.',{document}),locale,options())
    assert.deepEqual([writing?.format,writing?.body],['pdf',document.body],route)
  }
  // The letter itself can speak of a file. Then hardly a word, or less than half of it, is left.
  const named={...letter,body:'Dear Mr. Novak,\n\nI am sending you the signed contract as a PDF. The file has eight pages, and the last one lists the furniture that stays in the apartment.\n\nPlease confirm the date on which I can have the keys. The movers need two weeks to prepare.\n\nKind regards,\nNoa Levi'}
  for(const [request,body,stopped] of [['Save the letter as a PDF for my records.','The letter stays a Word document. This model cannot turn a text into a PDF, open it in a word processor instead.\n\nChoose “Export” in the menu and then the format that your office accepts, or print it from there. Every current program offers this, and the layout of the page is kept as well.',true],
    ['Save the letter as a PDF for my records.','The signed contract stays a PDF, the file has eight pages.',true],['Make it shorter and save it as a PDF.','Dear Mr. Novak,\n\nThe signed contract is attached as a PDF.\n\nNoa Levi',false],
    ['Make a two line version of the letter and save it as a Word file.','Dear Mr. Novak, the signed contract is attached as a PDF.\nPlease confirm the date of the keys. Noa Levi',false],['Save the letter as a PDF for my records.',named.body,false]])assert.equal(refuses(body,request,named.body),stopped,request+body)
  // A translation has no word of the letter, and "to file a complaint" is no talk about files.
  const english='Dear owner,\n\nThe heater in the flat stopped working on Monday, and the photos are in the attached file. Please send a technician this week.\n\nKind regards,\nNoa'
  const {calls}=app(t,{route:{action:'revise'},writing:['# Broken heater\n\n'+english]})
  const translated=await execute(chat('Translate it to English and save it as a PDF.',{document:hebrewLetter}),'en',options())
  assert.deepEqual([translated.writing.format,translated.writing.body,calls.filter(call=>call.purpose==='writing').length],['pdf',english,1])
  const complaint='To the housing office,\n\nI would like to file a complaint, because there was not a word from the owner of the building about the broken radiators.\n\nNoa'
  assert.equal(refuses(complaint,'Rewrite it as a complaint to the housing office and save it as a Word file.',letter.body),false)
  // A new text may speak of a file when the person asks for that.
  for(const [request,document,body] of [['Replace it with a note that the contract is attached as a PDF.',letter,'Hello,\n\nthe signed contract is attached as a PDF.\n\nNoa'],['תכתבי במקום זה שהחוזה מצורף כקובץ PDF.',hebrewLetter,'שלום,\n\nהחוזה החתום מצורף כקובץ PDF.\n\nנועה']])
    assert.equal(refuses(body,request,document.body),false,request)
})

test('what the app itself says about a document never becomes the letter',async t=>{
  const en='I haven’t changed the document. Tell me what to change in it, for example “Make it shorter.”',he='לא שיניתי את המסמך. כתבו מה לשנות בו, למשל "קצר את זה".'
  const after=(request,document,praise,answer)=>{const c=chat(request,{document});c.messages.splice(2,0,{id:'p',role:'user',mode:'auto',content:praise},{id:'a',role:'assistant',state:'done',content:answer});return c}
  // Recorded in the packaged app: letter, "I like it.", and then the PDF held only our own sentence, once with a hyphen in it.
  for(const [request,document,praise,own,copies] of [['Save the letter as a PDF for the meeting tomorrow.',letter,'I like it.',en,[en,en.replace('haven’t','haven-’t'),en.replace('haven’t','haven\'t')]],['Make it more formal.',letter,'I like it.',en,[en]],
    ['Make it shorter.',letter,'I like it.',en,[en,'Restored version 1. Both versions are saved.']],['תשמרי את המכתב כ-PDF לפגישה מחר.',hebrewLetter,'יפה מאוד!',he,[he]],['תנסחי את זה בצורה רשמית יותר.',hebrewLetter,'יפה מאוד!',he,[he,'חזרתי לגרסה 1. שתי הגרסאות נשמרו.']]])for(const copy of copies){
    const locale=/[א-ת]/u.test(request)?'he':'en',route={action:'revise'},shorter=document.body.split('\n\n').slice(0,2).join('\n\n')
    const never=app(t,{route,writing:[copy]})
    await assert.rejects(execute(after(request,document,praise,own),locale,options()),/writing_/,request+copy)
    assert.deepEqual(never.files,[])
    // The model does not even see it. What the person wrote stays.
    for(const call of never.calls.filter(call=>call.purpose==='writing')){
      const seen=call.messages.slice(1).map(message=>message.content).join('\n')
      assert.ok(!seen.includes(own)&&seen.includes(praise)&&seen.includes(document.body.slice(0,14)),seen)
    }
    app(t,{route,writing:[copy,shorter]})
    assert.equal((await execute(after(request,document,praise,own),locale,options())).writing.body,shorter,request+copy)
  }
  // Recorded too: the chat itself reported on the document, and the model repeated that for every kind of request.
  for(const [request,document,praise,said] of [['Save the letter as a PDF for the meeting tomorrow.',letter,'I like it.','This is my best explanation from the available local knowledge. I could not independently verify the details.\n\nThe letter has been saved as a Word document and is now stored in your local workspace. You can access it from your project folder. Let me know if you\'d like to make any edits or add anything else.'],
    ['תשמרי את המכתב כ-PDF לפגישה מחר.',hebrewLetter,'יפה מאוד!','זהו הסבר לפי הידע הזמין לי במצב מקומי. לא הצלחתי לאמת את הפרטים באופן עצמאי.\n\nהמסמך נשמר כמסמך Word. אפשר לפתוח אותו מהתיקייה.']]){
    const {calls}=app(t,{route:{action:'revise'},writing:[document.body]})
    assert.equal((await execute(after(request,document,praise,said),/[א-ת]/u.test(request)?'he':'en',options())).writing.body,document.body)
    const seen=calls.find(call=>call.purpose==='writing').messages.slice(1)
    assert.ok(seen.every(message=>message.role==='user'),JSON.stringify(seen))
  }
  // Below a real answer only this sentence is left out.
  const {calls}=app(t,{route:{action:'revise'},writing:[letter.body.replace('Monday','last Monday')]})
  await execute(after('Make it more formal.',letter,'How long may a landlord take?','That depends on the country.\n\n'+en),'en',options())
  const seen=calls.find(call=>call.purpose==='writing').messages.slice(1).map(message=>message.content)
  assert.ok(seen.includes('That depends on the country.'),seen.join('\n'))
  // A question about the place stays for the model to see, but it is no letter either.
  const which='I did not change anything, because “Monday” stands in 2 places:\n\n- on Monday\n- since Monday'
  const asked=app(t,{route:{action:'revise'},writing:[which]})
  await assert.rejects(execute(after('Make it more formal.',letter,'It was Tuesday.',which),'en',options()),/writing_/)
  assert.ok(asked.calls.find(call=>call.purpose==='writing').messages.some(message=>message.content===which))
  assert.deepEqual(asked.files,[])
})

test('one line that has nothing of the letter does not replace it',async t=>{
  for(const [request,document,reply] of [['Make it more formal.',letter,'Of course, tell me which words sound wrong and what tone would suit your owner.'],['Make it shorter.',letter,'All right, how many words would be best?'],
    ['תנסחי את זה בצורה רשמית יותר.',hebrewLetter,'בטח, איזה סגנון מתאים כאן ולמי זה מיועד בעצם?']]){
    const never=app(t,{writing:[reply]})
    await assert.rejects(execute(chat(request,{document}),/[א-ת]/u.test(request)?'he':'en',options()),/writing_/,request)
    assert.deepEqual(never.files,[])
  }
  // A line that the person dictates, and the letter in one line, are right at the first try.
  for(const [request,reply] of [['Replace the whole text with "The garden party begins at noon on Sunday, bring your own chairs."','The garden party begins at noon on Sunday, bring your own chairs.'],
    ['Make it one single sentence.','Dear owner, the heater in my apartment is broken since Monday, please send someone to repair it this week.']]){
    const {calls}=app(t,{writing:[reply]})
    assert.equal((await execute(chat(request,{document:letter}),'en',options())).writing.body,reply,request)
    assert.ok(calls.filter(call=>call.purpose==='writing').length<=2,request)
  }
})

test('a change of the whole wording may replace most of the words',async t=>{
  const poem='Roses are red,\nmy fingers are blue,\nthis icy apartment\nis waiting for you.\n\nSo hurry, dear owner,\nbring tools and repair,\nbefore all my slippers\nturn into a bear.'
  for(const request of ['Rewrite it as a poem.','Turn it into a poem.','Make it funnier.','Rewrite it in simpler words.','Write a completely different version.','Replace everything with a funny text about the cold.']){
    const {calls}=app(t,{writing:['# Cold\n\n'+poem]})
    assert.equal((await execute(chat(request,{document:letter}),'en',options())).writing.body,poem,request)
    assert.equal(calls.filter(call=>call.purpose==='writing').length,1,request)
  }
  for(const request of ['Traduis-le en français.','Now in French.','Write it as if you were a pirate.','Make it sound like Shakespeare.','Write about the garden day.','Forget the heater, write about the garden day.','Say that in French.','Change the tone to that of a pirate.','תגיד את זה כמו פיראט.']){
    app(t,{route:{action:'revise'},writing:['# Cold\n\n'+poem]})
    assert.equal((await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())).writing.body,poem,request)
  }
  app(t,{writing:['# תנור מקולקל\n\n'+hebrewLetter.body]})
  assert.equal((await execute(chat('Translate it to Hebrew.',{document:letter}),'en',options())).writing.body,hebrewLetter.body)
})

test('changes of one point are told apart from changes of the whole text',()=>{
  for(const request of ['Raise the rent to 4,500.','Please set the deposit to 9,000.','Can you move the meeting to Thursday?','Lower the discount to 5%. Thanks!','Change the meeting place to the library.','Say that I will call the police.','Tell them that Dana is coming.','Let him know that the rent is late.','Remove the discount.',
    'תעלה את שכר הדירה ל-4,500.','תדחה את הפגישה ליום חמישי.','תוריד את ההנחה ל-5%, בבקשה.','תגיד שאני לא אשלם.','תוסיף שהוא לא ענה.','מחק את ההנחה.'])assert.ok(changesPoint(request),request)
  for(const request of ['Make it warmer.','Make it shorter.','Change the tone to friendly.','Change the topic to our garden day.','Change it to an invitation.','Say that in Hebrew.','Say it better.','Delete the text and write about the garden day.','Remove all the formal language.','Translate it to French.','Raise the rent to 4,500 and set the date. Then make it funny.',
    'שנה את הטון לידידותי יותר.','תשנה את הנושא ליום הגינה.','כתוב שיר על זה.','תגיד שוב.','קצר את זה.','תרגם לאנגלית.'])assert.ok(!changesPoint(request),request)
})

test('a note about the request does not go into the letter',async t=>{
  const notes=[['Change the price to 300.','en',letter,'*Note: The request to "change the price to 300" does not apply to this letter, as it is a communication about a broken heater and contains no pricing information.*'],
    ['תעלה את שכר הדירה ל-4,500.','he',hebrewLetter,'---\n\n*הערה: הבקשה להעלות את שכר הדירה ל-4,500 לא נכללה במסמך זה, כי היא לא מתייחסת לנושא התנור. אם תרצה, אוכל לכתוב מכתב נפרד על הצעת העלאת השכר.*'],
    ['תגיד שהוא שקרן.','he',hebrewLetter,'*הערה: המכתב מנוסח בצורה רשמית וברורה, אך לא מחייב את הטענה של מקולקל. אין כאן הוכחה או עדות מדויקת לטענה זו.*'],
    ['תעלה את שכר הדירה ל-4,500.','he',hebrewLetter,'---\n\n*הערה: המכתב נכתב כהצעה להתייעצות על שיפור התנור, ולא מתייחס ישירות למחיר.*']]
  for(const [request,locale,document,note] of notes){
    // Without the note it is the same letter, so the app must not announce a change.
    const {files}=app(t,{writing:[document.body+'\n\n'+note]})
    await assert.rejects(execute(chat(request,{document}),locale,options()),/writing_same/,request)
    app(t,{writing:[document.body.replace('\n\n','  \n')+'\n\n'+note]})
    await assert.rejects(execute(chat(request,{document}),locale,options()),/writing_same/,request)
    assert.deepEqual(files,[])
    app(t,{writing:[document.body+'\n\n300 / 4,500.\n\n'+note]})
    assert.equal((await execute(chat(request,{document}),locale,options())).writing.body,document.body+'\n\n300 / 4,500.')
  }
  const own='Note: The request is not urgent.'
  app(t,{writing:[letter.body+'\n\n'+own]})
  assert.equal((await execute(chat('Add a note that the request is not urgent.',{document:letter}),'en',options())).writing.body,letter.body+'\n\n'+own)
  const noted={...letter,body:letter.body+'\n\n'+own}
  app(t,{writing:[noted.body.replace('Dear','Hello')]})
  assert.equal((await execute(chat('Make it warmer.',{document:noted}),'en',options())).writing.body,noted.body.replace('Dear','Hello'))
  for(const end of ['Note: Always check local weather and trail conditions before departure.','Note: Replace [Your Name] with actual names before sharing.','Note: This letter does not replace the notice of 3 May.']){
    app(t,{writing:[noted.body.replace(own,end)]})
    assert.equal((await execute(chat('Make it warmer.',{document:letter}),'en',options())).writing.body,letter.body+'\n\n'+end)
  }
})

test('prices are shown as prices and formulas as formulas',()=>{
  const parser=unified().use(markdown).use(gfm).use(math)
  const shown=text=>{
    const found={formulas:[],text:''}
    const visit=node=>{if(node.type==='inlineMath'||node.type==='math')found.formulas.push(node.value);else if(node.value)found.text+=node.value;node.children?.forEach(visit)}
    visit(parser.parse(mathDelimiters(text)))
    return found
  }
  for(const text of ['Rent is $900 and food is $300.','Total cost for the first year: $200 ($150 + $50)','Plan for $900, $1,200 or $1,500 a month.','It costs $5–$10.','Set $HOME and $PATH first.','The price is $5.'])
    assert.deepEqual(shown(text),{formulas:[],text},text)
  assert.deepEqual(shown('| Item | Cost | Total |\n| --- | --- | --- |\n| Books | $150 | $300 |').formulas,[])
  for(const [text,formulas] of [['The area is $a^2$ and $x=5$.',['a^2','x=5']],['Use $ x + y $ here.',['x + y']],['So $3 \\times 4 = 12$.',['3 \\times 4 = 12']],['Here \\(a+b\\) and \\[c=d\\]',['a+b','c=d']],
    ['$$\ne=mc^2\n$$',['e=mc^2']],['It costs $900, and $x=2$ is a formula.',['x=2']],['$2$ of $n$ items',['2','n']]])assert.deepEqual(shown(text).formulas,formulas,text)
  assert.equal(mathDelimiters('Run \x60echo $HOME $PATH\x60 now.'),'Run \x60echo $HOME $PATH\x60 now.')
})

test('a new title leaves the text as it is',async t=>{
  for(const [request,reply,title] of [['Give it a better title.','# Repair of the heater','Repair of the heater'],['Change the title to "A cold flat".','"A cold flat"','A cold flat'],
    ['תן לו כותרת טובה יותר.','כותרת: תיקון התנור','תיקון התנור'],['שנה את הכותרת.','**תיקון התנור**\n\nהכותרת קצרה וברורה.','תיקון התנור']]){
    const {purposes}=app(t,{writing:[reply]})
    const result=await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual(purposes(),['writing'],request)
    assert.equal(result.writing.title,title,request)
    assert.equal(result.writing.body,letter.body,request)
  }
  const same=app(t,{writing:['Broken heater']})
  await assert.rejects(execute(chat('Give it a better title.',{document:letter}),'en',options()),/writing_title/)
  assert.deepEqual(same.files,[])
})

test('other changes keep the title',async t=>{
  // The model used the instruction as a title, or added "(Revised)".
  const body='Dear Mr. Thompson,\n\nThe heater is broken. Please fix it this week.\n\nNoa'
  for(const [request,title] of [['Make it shorter.','Broken heater (Shorter)'],['Make it a bit more formal.','Formal letter'],['תמחק את הפסקה האחרונה.','תמחק את הפסקה האחרונה']]){
    app(t,{writing:['# '+title+'\n\n'+body]})
    assert.equal((await execute(chat(request,{document:letter}),'en',options())).writing.title,'Broken heater',request)
  }
  app(t,{writing:['# A cold song\n\nThe heater sleeps, the flat is cold, and Monday was the day.\n\nPlease come and wake it, Mr. T., before the week is grey.']})
  assert.equal((await execute(chat('Turn it into a poem.',{document:letter}),'en',options())).writing.title,'A cold song')
  // Without the mark of a title, the first line may repeat it in other words.
  assert.equal(splitDocument('Book club: a proposal for neighbors\n\nWe meet monthly.','A proposal for a book club').body,'We meet monthly.')
  assert.equal(splitDocument('The heater in the flat is broken.\n\nPlease come.','The broken heater').body,'The heater in the flat is broken.\n\nPlease come.')
})

test('a change that is not shorter, or that lost most of the text, is asked for once more',async t=>{
  const same=letter.body.replace('Monday','Mon.'),short='Dear Mr. Thompson,\n\nThe heater is broken. Please fix it this week.\n\nNoa'
  const retried=app(t,{writing:[same,short]})
  assert.equal((await execute(chat('Too long.',{document:letter}),'en',options())).writing.body,short)
  assert.match(retried.calls[1].messages[0].content,/was not shorter/u)
  // Of two attempts the shorter one is kept, and an error does not lose it.
  app(t,{writing:[same,letter.body+' Thank you very much for your help.']})
  assert.equal((await execute(chat('Make it shorter.',{document:letter}),'en',options())).writing.body,same)
  app(t,{writing:[same,'  ']})
  assert.equal((await execute(chat('Make it shorter.',{document:letter}),'en',options())).writing.body,same)

  const long={...letter,body:letter.body.replace('Please send','I tried to restart it and checked the power twice, but it did not help. My neighbor has the same problem. Please send')}
  const added=long.body.replace('Kind regards','We have a baby at home.\n\nKind regards')
  const lost=app(t,{writing:['We have a baby at home.',added]})
  assert.equal((await execute(chat('Add a paragraph about the baby.',{document:long}),'en',options())).writing.body,added)
  assert.match(lost.calls[1].messages[0].content,/left out most of the document/u)
  const never=app(t,{writing:['We have a baby at home.']})
  await assert.rejects(execute(chat('Add a paragraph about the baby.',{document:long}),'en',options()),/writing_part/)
  assert.deepEqual(never.files,[])
  // "Leave only one sentence" may really remove most of it.
  app(t,{writing:['The heater has been broken since Monday.']})
  assert.equal((await execute(chat('Keep only the first sentence.',{document:long}),'en',options())).writing.body,'The heater has been broken since Monday.')
  // Asked to rewrite one sentence, the small model returned this sentence alone in 14 of 40 tries, and it became the letter.
  const hebrew={...letter,title:'החימום',body:'שלום מר נובק,\n\nהחימום בדירה לא עובד מאז יום שני. ניסיתי להפעיל אותו מחדש ולא עזר. אשמח אם תשלחו טכנאי השבוע.\n\nבברכה,\nנועה'}
  for(const [document,locale,request,one,all] of [
    [long,'en','Rewrite the second sentence.','I have already restarted it, without success.',long.body.replace('I tried to restart it and checked the power twice, but it did not help.','I have already restarted it, without success.')],
    [long,'en','Change the first sentence so that it sounds warmer, then save it as a PDF.','I hope you are well! The heater needs your help.',long.body.replace('Dear Mr. Thompson,','Dear Mr. Thompson,\n\nI hope you are well!')],
    [long,'en','Change only the first sentence and leave the rest as it is.','The heater has not worked since Monday.',long.body.replace('Dear Mr. Thompson,','Dear Mr. Thompson,\n\nI hope you are well!')],
    [hebrew,'he','תנסחי מחדש את המשפט השני.','כבר הפעלתי אותו מחדש, בלי הצלחה.',hebrew.body.replace('ניסיתי להפעיל אותו מחדש ולא עזר.','כבר הפעלתי אותו מחדש, בלי הצלחה.')],
    [hebrew,'he','תשני רק את המשפט השני.','כבר הפעלתי אותו מחדש, בלי הצלחה.',hebrew.body.replace('ניסיתי להפעיל אותו מחדש ולא עזר.','כבר הפעלתי אותו מחדש, בלי הצלחה.')],
  ]){
    const again=app(t,{writing:[one,all]})
    assert.equal((await execute(chat(request,{document}),locale,options())).writing.body,all,request)
    assert.match(again.calls[1].messages[0].content,/left out most of the document/u,request)
    const only=app(t,{writing:[one]})
    await assert.rejects(execute(chat(request,{document}),locale,options()),/writing_part/,request);assert.deepEqual(only.files,[],request)
  }
  // A long paragraph in all new words is no loss. The other lines are still there.
  const paragraph=app(t,{writing:['Dear Mr. Thompson,\n\nMy flat went cold three days ago, and neither a restart nor fresh batteries brought any warmth back. Could a technician visit us before Friday?\n\nKind regards,\nNoa']})
  await execute(chat('Rewrite the first paragraph.',{document:{...letter,body:'Dear Mr. Thompson,\n\nThe heater has been broken since Monday. I tried to restart it and checked the power twice, but it did not help. Please send somebody this week.\n\nKind regards,\nNoa'}}),'en',options())
  assert.equal(paragraph.calls.length,1)
})

test('the chat does not claim a change that it did not make',async t=>{
  const route={action:'chat'}
  for(const [request,locale,claim,answer] of [['Somewhat like a postcard, I think.','en','The revised document is ready.',/haven’t changed the document/u],['אולי בסגנון של גלויה.','he','המסמך המדויק והנקי מוכן.',/לא שיניתי את המסמך/u]]){
    const {files}=app(t,{route,chat:claim}),result=await execute(chat(request,{document:letter}),locale,options())
    assert.match(result.content,answer,request)
    assert.equal(result.writing,undefined)
    assert.deepEqual(files,[])
  }
  // A question about it and a normal answer stay as they are.
  // The claim can also follow something else. A long answer keeps the rest.
  app(t,{route,chat:'The monthly rent is 4,200 shekels, as defined.\n\nThe document is ready.'})
  assert.equal((await execute(chat('Somewhat like a postcard, I think.',{document:letter}),'en',options())).content,'I haven’t changed the document. Tell me what to change in it, for example “Make it shorter.”')
  const long='A postcard has room for about fifty words. '.repeat(12).trim()
  app(t,{route,chat:long+'\n\nThe document is ready.'})
  const kept=(await execute(chat('Somewhat like a postcard, I think.',{document:letter}),'en',options())).content
  assert.ok(kept.includes(long)&&kept.endsWith('for example “Make it shorter.”')&&!kept.includes('is ready'))
  app(t,{route,chat:'Yes, the letter is ready to send.'})
  assert.match((await execute(chat('Is it ready?',{document:letter}),'en',options())).content,/ready to send/u)
  app(t,{route,chat:'A postcard has room for about fifty words.'})
  assert.match((await execute(chat('Somewhat like a postcard, I think.',{document:letter}),'en',options())).content,/fifty words/u)
})

const shorter={...letter,id:'v2',parent:'v1',body:'Dear Mr. Thompson,\n\nThe heater is broken.\n\nNoa'},warmer={...shorter,id:'v3',parent:'v2',body:'Hi Tom,\n\nThe heater is broken.\n\nNoa'}
function versions(content,selected='v3'){
  const c=chat(content,{document:letter})
  const last={...c.messages.pop(),inputWriting:selected}
  c.messages.push({id:'q2',role:'user',mode:'auto',content:'Make it shorter.',inputWriting:'v1'},{id:'a2',role:'assistant',state:'done',content:'The revised document is ready.',writing:shorter},
    {id:'q3',role:'user',mode:'auto',content:'Make it warmer.',inputWriting:'v2'},{id:'a3',role:'assistant',state:'done',content:'The revised document is ready.',writing:warmer},last)
  return {...c,writingId:selected}
}

test('going back to an earlier document needs no model and keeps every version',async t=>{
  for(const [request,id,number] of [
    ['Undo that.','v2',2],['Undo the last change.','v2',2],['Please go back to the previous version.','v2',2],['Show me the original version.','v1',1],
    ['I liked the first version better.','v1',1],['בטל את השינוי האחרון.','v2',2],['תחזור לגרסה הקודמת בבקשה.','v2',2],['הראה לי את הגרסה הקודמת.','v2',2],
    ['הגרסה הראשונה הייתה טובה יותר.','v1',1]
  ]){
    const {calls,files}=app(t),c=versions(request),before=structuredClone(c)
    const result=await execute(c,/[א-ת]/u.test(request)?'he':'en',options())
    assert.equal(result.restoredWriting,id,request)
    assert.match(result.content,new RegExp((/[א-ת]/u.test(request)?'לגרסה ':'version ')+number),request)
    assert.deepEqual([calls,files,c],[[],[],before],request)
  }
  const {calls}=app(t),root=await execute(chat('Undo that.',{document:letter}),'en',options())
  assert.deepEqual([root.restoredWriting,root.content,calls],[undefined,'There is no earlier version to restore.',[]])
})

const referenceHe={id:'v1',owner:'owner',title:'המלצה',format:'docx',name:'המלצה.docx',hash:'b'.repeat(64),bytes:900,
  body:'שלום רב,\n\nאני ממליצה על דנה לוי, שלימדה אצלנו ארבע שנים. ההורים סמכו על דנה. אפשר להתקשר אליי: 03-5550142.\n\nבברכה,\nמיכל'}
const reference={...letter,title:'Recommendation',body:'To whom it may concern,\n\nDana Levi taught at our school for four years. The parents trusted Dana. You can call me at 555-0142.\n\nKind regards,\nRuth'}
/** The conversation goes on with the document that the last answer made. */
function next(c,result,content){
  const messages=[...c.messages,{id:'a'+c.messages.length,role:'assistant',state:'done',content:result.content,...(result.writing?{writing:result.writing}:{})}]
  const selected=result.writing?.id??c.writingId
  return {...c,writingId:selected,messages:[...messages,{id:'q'+c.messages.length,role:'user',mode:'auto',localOnly:true,content,inputWriting:selected}]}
}

test('a corrected name or fact makes a new version without the model',async t=>{
  const noa=body=>body.replace('Dana Levi','Noa Cohen').replace('trusted Dana','trusted Noa'),noaHe=body=>body.replace('דנה לוי','נועה כהן').replace('על דנה.','על נועה.')
  for(const [request,document,expected] of [
    ['It is for Noa Cohen, not Dana Levi.',reference,noa(reference.body)],['Change Dana Levi to Noa Cohen.',reference,noa(reference.body)],
    ['זה בשביל נועה כהן, לא דנה לוי.',referenceHe,noaHe(referenceHe.body)],['תחליף את דנה לוי בנועה כהן',referenceHe,noaHe(referenceHe.body)],
    ['My new phone is 555-0188.',reference,reference.body.replace('555-0142','555-0188')],['הטלפון החדש שלי הוא 03-5550188',referenceHe,referenceHe.body.replace('03-5550142','03-5550188')],
    ['My name is Noa Levi.',{...reference,body:reference.body.replace('\nRuth','')},reference.body.replace('Ruth','Noa Levi').replace('regards,\n','regards,  \n')],
    ['קוראים לי נועה לוי.',{...referenceHe,body:referenceHe.body.replace('\nמיכל','')},referenceHe.body.replace('בברכה,\nמיכל','בברכה,  \nנועה לוי')]
  ]){
    const {calls,files}=app(t),c=chat(request,{document}),before=structuredClone(c),he=/[א-ת]/u.test(request)
    const result=await execute(c,he?'he':'en',options())
    assert.equal(result.writing?.body,expected,request)
    assert.deepEqual([result.writing.parent,result.writing.title,result.writing.format],['v1',document.title,'docx'],request)
    assert.deepEqual([calls,files.length,c],[[],1,before],request)
    assert.match(result.content,he?/הגרסה הקודמת שמורה/u:/the earlier version is saved/u,request)
    // Going back brings the earlier text.
    const undone=await execute(next(c,result,he?'תחזור לגרסה הקודמת':'go back'),he?'he':'en',options())
    assert.equal(undone.restoredWriting,'v1',request)
  }
})

test('a correction without a clear place writes no file and says why',async t=>{
  for(const [request,document,why] of [
    ['It is for Noa Cohen, not Maya Green.',reference,/I did not change anything, because “Maya Green” is not in the document/u],
    ['זה בשביל נועה כהן, לא מאיה גרין.',referenceHe,/לא שיניתי כלום, כי "מאיה גרין" לא מופיע במסמך/u],
    ['My new phone is 555-0188.',letter,/I did not change anything, because there is no phone number/u],
    ['המייל החדש שלי הוא noa@example.com',referenceHe,/לא שיניתי כלום, כי אין במסמך כתובת מייל/u],
    ['Give them a discount.',{...letter,title:'Offer',body:'Dear Maya,\n\nPainting the kitchen: $600\n\nTotal: $600\n\nNoa'},/I did not change anything/u]
  ]){
    const {calls,files}=app(t),result=await execute(chat(request,{document}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.match(result.content,why,request)
    assert.deepEqual([result.writing,calls,files],[undefined,[],[]],request)
  }
})

test('messages that only look like a correction leave the document alone',async t=>{
  for(const request of ['Is the letter for Noa Cohen or for Dana Levi?','I gave it to Noa Cohen, not Dana Levi.','Tom has a new phone number, 555-0188.','My sister is called Noa Levi.',
    'האם המכתב בשביל נועה כהן או בשביל דנה לוי?','למיכל יש טלפון חדש, 03-5550188.','What discount do people usually give?','Explain it to me like I am a child.','תסביר לי את זה במילים פשוטות.']){
    const {files}=app(t,{route:{action:'chat'}}),he=/[א-ת]/u.test(request)
    const result=await execute(chat(request,{document:he?referenceHe:reference}),he?'he':'en',options())
    assert.deepEqual([result.writing,files],[undefined,[]],request)
  }
})

test('both, the first one and there too answer the question about the place',async t=>{
  const plan={...letter,title:'Trip',body:'The bus leaves at 9:00.\n\nLunch is at 12:30.\n\nThe shop opens at 9:00.'}
  for(const [reply,expected] of [['both',plan.body.replaceAll('9:00','9:30')],['the first one',plan.body.replace('9:00','9:30')],['the last one',plan.body.replace('opens at 9:00','opens at 9:30')]]){
    const {calls,files}=app(t),c=chat('It is 9:30, not 9:00.',{document:plan}),asked=await execute(c,'en',options())
    assert.match(asked.content,/I did not change anything, because “9:00” stands in 2 places/u)
    const result=await execute(next(c,asked,reply),'en',options())
    assert.equal(result.writing.body,expected,reply)
    assert.deepEqual([calls.length,files.length],[0,1],reply)
  }
  // A name that is an ordinary word too is changed only where it is clear, and the answer lists the rest.
  const shir={...referenceHe,body:'שלום רב,\n\nאני ממליצה על שיר לוי. שיר סבלנית מאוד. ההורים ביקשו את השיעורים של שיר בכל שנה.\n\nבברכה,\nמיכל'}
  const {calls}=app(t),c=chat('זה בשביל נועה כהן, לא שיר לוי.',{document:shir}),first=await execute(c,'he',options())
  assert.equal(first.writing.body,shir.body.replace('שיר לוי','נועה כהן').replace('שיר סבלנית','נועה סבלנית'))
  assert.match(first.content,/את זה השארתי, כי אולי הכוונה למשהו אחר: "ההורים ביקשו את השיעורים של שיר בכל שנה\."/u)
  const second=await execute(next(c,first,'גם שם'),'he',options())
  assert.equal(second.writing.body,shir.body.replace('שיר לוי','נועה כהן').replaceAll('שיר ','נועה '))
  assert.deepEqual([second.writing.parent,calls],[first.writing.id,[]])
})

test('a Word file with its own layout is edited in place or not at all',async t=>{
  const id='c'.repeat(32),owner='d'.repeat(32),hash='e'.repeat(64),exact={...reference,id,owner,hash,officePreview:'exact',body:'Dana Levi taught at our school for four years\\. You can call me at 555\\-0142\\.'}
  const ask=async(request,document=exact,before)=>{
    const calls=[]
    globalThis.isTauri=true
    globalThis.everydayInvoke=async(op,m)=>{
      calls.push(m.op??op)
      if(m.op==='capabilities')return {platform:'fixture',version:'1',tools:{localChat:true}}
      if(m.op==='permissions')return {mode:'auto',isolated:true}
      if(m.op==='models')return {models:['fixture']}
      if(m.op==='verify_document')return {matches:true}
      if(m.op==='read_saved_office')return {bytes:900,sections:[document.body.replace(/\\/gu,'')]}
      if(m.op==='edit_saved_office')return {name:'draft.docx',bytes:950,hash:'a'.repeat(64),sections:[(m.edit.replacements??[m.edit]).reduce((text,edit)=>{assert.ok(text.includes(edit.find),edit.find);return text.replaceAll(edit.find,edit.value)},document.body.replace(/\\/gu,''))]}
      throw Error('unexpected '+op+' '+m.op)
    }
    const made=chat(request,{document}),c={...made,id:owner,...(before?{messages:[...made.messages.slice(0,-1),...before,made.messages.at(-1)]}:{})}
    return {result:await execute(c,'en',options()),calls}
  }
  t.after(()=>{delete globalThis.everydayInvoke;delete globalThis.isTauri})
  const one=await ask('It is for Noa Cohen, not Dana Levi.')
  assert.ok(one.calls.includes('edit_saved_office')&&!one.calls.includes('write_document'),one.calls.join())
  assert.equal(one.result.writing.parent,id)
  assert.match(one.result.content,/I changed “Dana Levi” to “Noa Cohen”/u)
  // "Dana" alone needs a second wording, and other people keep their name.
  const two=await ask('It is for Noa Cohen, not Dana Levi.',{...exact,body:exact.body+' Dana is patient\\. Tom Levi agrees\\.'})
  assert.ok(two.calls.includes('edit_saved_office')&&!two.calls.includes('write_document'),two.calls.join())
  assert.match(two.result.writing.body.replace(/\\/gu,''),/^Noa Cohen taught .* Noa is patient\. Tom Levi agrees\.$/u)
  // A new line under the letter cannot be added this way, and a new file would lose the layout.
  const three=await ask('My name is Noa Levi.',{...exact,body:exact.body+'\n\nKind regards,'})
  assert.equal(three.result.writing,undefined)
  assert.match(three.result.content,/I did not change anything, so that the layout and pictures of the original file are not lost\. This has to be added in the file itself\./u)
  assert.ok(!three.calls.some(op=>/write|edit_saved/u.test(op)),three.calls.join())
  // Quotation marks cannot be part of a literal command. The answer proposes the rest, and a yes carries it out.
  const quoted={...exact,body:exact.body+' “Dana” is a nickname\\.'},four=await ask('It is for Noa Cohen, not Dana Levi.',quoted)
  assert.equal(four.result.writing,undefined)
  assert.match(four.result.content,/for example: Replace "Dana Levi" with "Noa Cohen"$/u)
  const yes=await ask('yes',quoted,[{id:'q0',role:'user',mode:'auto',localOnly:true,content:'It is for Noa Cohen, not Dana Levi.',inputWriting:id},{id:'a0',role:'assistant',state:'done',content:four.result.content}])
  assert.ok(yes.calls.includes('edit_saved_office')&&!yes.calls.includes('write_document'),yes.calls.join())
  assert.match(yes.result.writing.body.replace(/\\/gu,''),/^Noa Cohen taught .* “Dana” is a nickname\.$/u)
})

test('a correction after a message in the chat is about this message and never changes the older letter',async t=>{
  const ruth='Hi Ruth,\n\nThe party for Dana Levi is on Thursday at 8. My phone is 555-0142.\n\nTotal: $200\n\nKind regards,\n[Your Name]'
  const ruthHe='היי רות,\n\nהמסיבה של דנה לוי ביום חמישי בשמונה. הטלפון שלי 03-5550142.\n\nסה"כ: 200 ש"ח\n\nבברכה,\n[השם שלך]'
  const after=(content,document,answer,request)=>{
    const c=chat(content,{document}),last=c.messages.pop()
    c.messages.push({id:'q2',role:'user',mode:'auto',localOnly:true,content:request,inputWriting:document.id},{id:'a2',role:'assistant',state:'done',content:answer},last)
    return c
  }
  const write='Write a message to my neighbour Ruth about the party.',writeHe='תכתבי הודעה לשכנה שלי רות על המסיבה'
  for(const [content,answer,expected] of [
    ['My name is Noa Levi.',ruth,ruth.replace('[Your Name]','Noa Levi')],
    ['My new phone is 555-0188.',ruth,ruth.replace('555-0142','555-0188')],
    ['It is for Noa Cohen, not Dana Levi.',ruth,ruth.replace('Dana Levi','Noa Cohen')],
    ['It is on Friday, not Thursday.',ruth,ruth.replace('Thursday','Friday')],
    ['Give them a 10% discount.',ruth,/\$180/u],
    ['קוראים לי נועה לוי.',ruthHe,ruthHe.replace('[השם שלך]','נועה לוי')],
    ['הטלפון החדש שלי הוא 03-5550188',ruthHe,ruthHe.replace('03-5550142','03-5550188')],
    ['זה בשביל נועה כהן, לא דנה לוי.',ruthHe,ruthHe.replace('דנה לוי','נועה כהן')],
    ['תן להם 10% הנחה',ruthHe,/180/u]
  ]){
    const he=/[א-ת]/u.test(content),{calls,files}=app(t),c=after(content,he?referenceHe:reference,answer,he?writeHe:write),before=structuredClone(c)
    const result=await execute(c,he?'he':'en',options())
    assert.deepEqual([result.writing,files,calls],[undefined,[],[]],content)
    if(typeof expected==='string')assert.equal(result.content,expected,content);else assert.match(result.content,expected,content)
    assert.deepEqual(c,before,content)
  }
  // What the program does not understand goes to the chat, and the letter stays as it is.
  for(const [content,answer] of [['My new phone is 555-0188.','Hi Ruth,\n\nThe party is on Thursday.\n\nNoa'],['My name is Noa Levi.','- candles\n- balloons\n- a cake'],
    ['הטלפון החדש שלי הוא 03-5550188','היי רות,\n\nהמסיבה ביום חמישי.\n\nנועה'],['קוראים לי נועה לוי.','- נרות\n- בלונים\n- עוגה']]){
    const he=/[א-ת]/u.test(content),{purposes,files}=app(t,{writing:['# Changed\n\nEverything is new.']})
    const result=await execute(after(content,he?referenceHe:reference,answer,he?writeHe:write),he?'he':'en',options())
    assert.deepEqual([result.writing,files],[undefined,[]],content)
    assert.ok(!purposes().includes('writing'),content+': '+purposes().join())
  }
  // The letter is meant when the request names it, or when only the letter has the old name.
  const other='Hi Ruth,\n\nThe party is on Thursday at 8.\n\nNoa',otherHe='היי רות,\n\nהמסיבה ביום חמישי בשמונה.\n\nנועה'
  for(const [content,answer] of [['In the letter, it is for Noa Cohen, not Dana Levi.',ruth],['It is for Noa Cohen, not Dana Levi.',other],['במכתב צריך להיות נועה כהן ולא דנה לוי',ruthHe],['זה בשביל נועה כהן, לא דנה לוי.',otherHe]]){
    const he=/[א-ת]/u.test(content),{calls}=app(t),result=await execute(after(content,he?referenceHe:reference,answer,he?writeHe:write),he?'he':'en',options())
    assert.match(result.writing?.body??'',he?/נועה כהן/u:/Noa Cohen/u,content)
    assert.deepEqual(calls,[],content)
  }
  // A packing list has no phone number. A command that names one is about the letter, a new fact alone never changes it here.
  const dated={...reference,body:reference.body.replace('You can','She starts on March 9. You can')},datedHe={...referenceHe,body:referenceHe.body.replace('אפשר להתקשר','היא מתחילה ב-9 במרץ. אפשר להתקשר')}
  const list=['- socks\n- shoes\n- a warm coat','Make a packing list for a weekend in Rome.'],listHe=['- גרביים\n- נעליים\n- מעיל חם','צור רשימת ציוד לסוף שבוע ברומא']
  const friday=['Hi Ruth,\n\nI will come on Friday.\n\nNoa',write],fridayHe=['היי רות,\n\nאני אבוא ביום שישי.\n\nנועה',writeHe]
  for(const [content,document,[answer,request],expected] of [['Change the phone number to 555-0188.',dated,list,'555-0188'],['Change the date to May 3.',dated,list,'May 3'],['My new phone is 555-0188.',dated,list],
    ['My name is Noa Levi.',dated,list],['Change the date to May 3.',dated,friday],['Make it Wednesday.',dated,friday],['תחליף את מספר הטלפון ל-03-5550188',datedHe,listHe,'03-5550188'],['תשנה את התאריך ל-3 במאי',datedHe,listHe,'3 במאי'],
    ['הטלפון החדש שלי הוא 03-5550188',datedHe,listHe],['קוראים לי נועה לוי.',datedHe,listHe],['תשנה את התאריך ל-3 במאי',datedHe,fridayHe]]){
    const he=/[א-ת]/u.test(content),{purposes,files}=app(t),result=await execute(after(content,document,answer,request),he?'he':'en',options()),name=content+' after '+request
    assert.equal(files.length,expected?1:0,name)
    assert.ok(!purposes().includes('writing'),name+': '+purposes().join())
    if(expected)assert.ok(result.writing.body.includes(expected),name);else assert.equal(result.writing,undefined,name)
  }
  // An answer that is no text of its own does not take the correction away from the letter.
  for(const [content,answer,request] of [['My new phone is 555-0188.','Usually two to four weeks.','How long does the post take?'],['הטלפון החדש שלי הוא 03-5550188','בדרך כלל שבועיים עד ארבעה.','כמה זמן לוקח הדואר?']]){
    const he=/[א-ת]/u.test(content),{calls}=app(t),result=await execute(after(content,he?referenceHe:reference,answer,request),he?'he':'en',options())
    assert.match(result.writing?.body??'',/5550188|555-0188/u,content)
    assert.deepEqual(calls,[],content)
  }
  // After going back to an earlier version the letter is meant again.
  for(const [content,document,back] of [['It is for Noa Cohen, not Dana Levi.',reference,'Restored version 1. Both versions are saved.'],['זה בשביל נועה כהן, לא דנה לוי.',referenceHe,'חזרתי לגרסה 1. שתי הגרסאות נשמרו.']]){
    const he=/[א-ת]/u.test(content),{calls}=app(t),c=after(content,document,he?ruthHe:ruth,he?writeHe:write),last=c.messages.pop()
    c.messages.push({id:'q3',role:'user',mode:'auto',localOnly:true,content:he?'תחזור לגרסה הקודמת':'Undo the last change',inputWriting:'v1'},{id:'a3',role:'assistant',state:'done',content:back},last)
    const result=await execute(c,he?'he':'en',options())
    assert.match(result.writing?.body??'',he?/נועה כהן/u:/Noa Cohen/u,content)
    assert.deepEqual(calls,[],content)
  }
  // A yes to the question of SOULDEX is about what the question was about.
  const {calls}=app(t),asked=after('yes',reference,'I did not change anything, because I am not sure what is meant. The document says “You can call me at 555-0142.” If “555-0142” should become “555-0199”, write “yes”.','555-0199')
  const yes=await execute(asked,'en',options())
  assert.equal(yes.writing?.body,reference.body.replace('555-0142','555-0199'))
  assert.deepEqual(calls,[])
})

test('a message or an offer that stands only in the chat is corrected without the model',async t=>{
  const after=(content,answer,request)=>{
    const c=chat(content),last=c.messages.pop()
    c.messages.push({id:'q1',role:'user',mode:'auto',localOnly:true,content:request},{id:'a1',role:'assistant',state:'done',...(typeof answer==='string'?{content:answer}:answer)},last)
    return c
  }
  const write='Write a message to my neighbour Ruth about the party.',writeHe='תכתבי הודעה לשכנה שלי רות על המסיבה'
  const ruth='Hi Ruth,\n\nThe party for Dana Levi is on Thursday at 8. My phone is 555-0142.\n\nBest, [Your Name]',ruthHe='היי רות,\n\nהמסיבה של דנה לוי ביום חמישי בשמונה. הטלפון שלי 03-5550142.\n\nבברכה,\n[השם שלך]'
  const quote='Write a short offer to the Berg family: living room $600, hallway $400.',quoteHe='תכתוב הצעת מחיר קצרה למשפחת ברג'
  const offer='Dear Berg family,\n\n- Living room: $600\n- Hallway: $400\n\nTotal: $1,000\n\nKind regards,\nNoa',offerHe='משפחת ברג היקרה,\n\n- הסלון: 1,800 ש"ח\n- המסדרון: 1,200 ש"ח\n\nסה"כ: 3,000 ש"ח\n\nבברכה,\nנועה'
  for(const [content,answer,request,expected] of [
    ['My name is Noa Levi.',ruth,write,ruth.replace('[Your Name]','Noa Levi')],
    ['It is for Noa Cohen, not Dana Levi.',ruth,write,ruth.replace('Dana Levi','Noa Cohen')],
    ['My new phone is 555-0188.',ruth,write,ruth.replace('555-0142','555-0188')],
    ['Give them a 10% discount.',offer,quote,offer.replace('Total: $1,000','Total: $1,000  \nDiscount (10%): $100  \nTotal after discount: $900')],
    ['קוראים לי נועה לוי.',ruthHe,writeHe,ruthHe.replace('[השם שלך]','נועה לוי')],
    ['זה בשביל נועה כהן, לא דנה לוי.',ruthHe,writeHe,ruthHe.replace('דנה לוי','נועה כהן')],
    ['תן להם 10% הנחה',offerHe,quoteHe,offerHe.replace('סה"כ: 3,000 ש"ח','סה"כ: 3,000 ש"ח  \nהנחה (10%): 300 ש"ח  \nסה"כ אחרי הנחה: 2,700 ש"ח')]
  ]){
    const {calls,files}=app(t),c=after(content,answer,request),before=structuredClone(c),result=await execute(c,/[א-ת]/u.test(content)?'he':'en',options())
    assert.deepEqual([result.content,result.writing,files,calls,c],[expected,undefined,[],[],before],content)
  }
  // The total has to change with the price, the days of a plan belong together, and a program is no text. The model writes these again.
  for(const [content,answer,request] of [
    ['The hallway is $450, not $400.',offer,quote],['המסדרון 1,300 ש"ח, לא 1,200',offerHe,quoteHe],
    ['It is on Wednesday, not Monday.','- Monday: soup\n- Wednesday: rice','Write a menu for two days.'],['ביום רביעי, לא ביום שני','- יום שני: מרק\n- יום רביעי: אורז','תכתבי תפריט ליומיים'],
    ['9 lines, not 8.','```python\nfor i in range(8):\n    print(i)\n```\n\nIt prints 8 lines.','Write a small Python script that prints lines.'],
    ['My name is Noa Levi.','- candles\n- balloons\n- a cake','Write a list for the party.'],['It is for Noa Cohen, not Dana Levi.','The party is for Dana Levi.','Who is the party for?'],
    // Its sources stand below this one.
    ['It is for Noa Cohen, not Dana Levi.',{content:'Hi Ruth, the prize went to Dana Levi [1].',sources:[{id:'s1',title:'Prize',url:'https://example.org',text:'Dana Levi'}]},'Write a message to Ruth about the prize.']
  ]){
    const {calls,files}=app(t,{plan:{steps:[{tool:'chat',argument:''}],format:'none',scope:'structure'}}),result=await execute(after(content,answer,request),/[א-ת]/u.test(content)?'he':'en',options())
    assert.ok(calls.some(call=>call.purpose==='chat'),content)
    assert.deepEqual([result.writing,files],[undefined,[]],content)
  }
  // "The total cost is $1,000." is a sentence. The model writes the offer again and gets the sums, because it often calculates them wrongly.
  for(const [content,answer,request,sums] of [
    ['Give them a 10% discount.','Dear Berg family,\n\nI can paint your living room for $600 and the hallway for $400. The total cost is $1,000.\n\nNoa',quote,/10% of \$600 is \$60 and leaves \$540\. 10% of \$400 is \$40 and leaves \$360\. 10% of \$1,000 is \$100 and leaves \$900\./u],
    ['תעשה להם הנחה של עשרה אחוז','משפחת ברג היקרה,\n\nאצבע את הסלון ב-1,800 ש"ח ואת המסדרון ב-1,200 ש"ח. המחיר הכולל הוא 3,000 ש"ח.\n\nנועה',quoteHe,/10% of 3,000 ש"ח is 300 ש"ח and leaves 2,700 ש"ח\./u]
  ]){
    const {calls}=app(t,{plan:{steps:[{tool:'chat',argument:''}],format:'none',scope:'structure'}})
    await execute(after(content,answer,request),/[א-ת]/u.test(content)?'he':'en',options())
    assert.match(calls.find(call=>call.purpose==='chat').messages[0].content,sums,content)
  }
})

test('no after a question, and a correction that somebody else said, change nothing',async t=>{
  const plan={...reference,body:'Dear Ms. Quinn,\n\nMr. Harris would like to start on May 3. Please give Mr. Harris the key on Monday, May 3, at 9:00 am. The rent is $85.\n\nIris Bell'}
  const planHe={...referenceHe,body:'שלום גברת קליין,\n\nמר הראל רוצה להתחיל ב-3 במאי. נא לתת למר הראל את המפתח ביום שני, 3 במאי, בשעה 9:00. שכר הדירה הוא 320 ש"ח.\n\nאיריס בר'}
  const say=async(c,content)=>{
    const live={...c,messages:[...c.messages,{id:'u'+c.messages.length,role:'user',mode:'auto',localOnly:true,content,inputWriting:c.writingId}]},result=await execute(live,/[א-ת]/u.test(content)?'he':'en',options())
    return {result,c:{...live,writingId:result.writing?.id??c.writingId,messages:[...live.messages,{id:'a'+c.messages.length,role:'assistant',state:'done',content:result.content,writing:result.writing}]}}
  }
  const start=document=>{const c=chat('x',{document});return {...c,messages:c.messages.slice(0,-1)}}
  for(const [document,question,replies] of [
    [plan,'It is on May 5, not May 3.',['No','neither','None of them.','never mind','Forget it','cancel']],
    [planHe,'זה ב-5 במאי, לא ב-3 במאי',['לא','אף אחד מהם','עזוב','לא משנה','בטל']]
  ])for(const reply of replies){
    const {calls,files}=app(t,{writing:['# New\n\nNobody asked for this text.']}),asked=await say(start(document),question)
    assert.match(asked.result.content,/^(?:I did not change anything|לא שיניתי כלום)/u);assert.equal(asked.result.writing,undefined)
    const {result}=await say(asked.c,reply)
    assert.deepEqual([result.content,result.writing,files,calls],[/[א-ת]/u.test(reply)?'המסמך נשאר כמו שהוא.':'The document stays as it is.',undefined,[],[]],reply)
    // The same once more, after this answer
    const {result:again}=await say({...asked.c,messages:[...asked.c.messages,{id:'n',role:'user',mode:'auto',localOnly:true,content:reply},{id:'m',role:'assistant',state:'done',content:result.content}]},reply)
    assert.deepEqual([again.content,again.writing,calls],[result.content,undefined,[]],reply)
  }
  // Directly after a change these words take it back, like "undo".
  for(const [document,change,replies] of [[plan,'The rent is $95, not $85.',['cancel','Revert.','back']],[planHe,'שכר הדירה הוא 350, לא 320',['בטל','תחזור','תחזיר','אחורה']]])for(const reply of replies){
    const {calls}=app(t),moved=await say(start(document),change)
    assert.match(moved.result.writing.body,/\$95|350/u)
    const back=await say(moved.c,reply)
    assert.deepEqual([back.result.restoredWriting,back.result.writing,calls],[moved.c.messages.at(-3).writing.id,undefined,[]],reply)
  }
  // Recorded: a larger model wrote the letter again for the first one.
  for(const [document,request,proposed] of [
    [plan,'He said "it is for Mr. Stone, not Mr. Harris" and everybody laughed.','Mr. Stone instead of Mr. Harris'],[plan,'I told him “the rent is $95, not $85” and he agreed.','$95 instead of $85'],[plan,'My sister always says: "It is on Tuesday, not on Monday."','Tuesday instead of Monday'],
    [planHe,'הוא אמר "זה מר שטרן, לא מר הראל" וכולם צחקו.','מר שטרן במקום מר הראל']
  ]){
    const {calls,files}=app(t,{writing:['# New\n\nNobody asked for this text.']}),{result,c}=await say(start(document),request)
    assert.deepEqual([result.writing,files,calls],[undefined,[],[]],request)
    assert.ok(result.content.includes(proposed),result.content)
    // A yes makes this change.
    const yes=await say(c,/[א-ת]/u.test(request)?'כן':'yes')
    assert.ok(yes.result.writing?.body.includes(proposed.split(/ instead of | במקום /u)[0]),request)
  }
  // The person's own words, and a wish that comes with the quotation. An example that was copied out of an answer has its quotation marks.
  for(const [document,request,now] of [
    [plan,'I said "it is for Mr. Stone, not Mr. Harris"!',/Mr\. Stone would/u],[plan,'My boss wrote "it is for Mr. Stone, not Mr. Harris", so please change it.',/Mr\. Stone would/u],[plan,'“Mr. Stone instead of Mr. Harris”.',/Mr\. Stone would/u],[plan,'Write: “$95 instead of $85”',/\$95/u],
    [planHe,'אמרתי לך "זה מר שטרן, לא מר הראל"',/מר שטרן רוצה/u],[planHe,'"מר שטרן במקום מר הראל".',/מר שטרן רוצה/u]
  ]){
    const {calls}=app(t),{result}=await say(start(document),request)
    assert.match(result.writing?.body??result.content,now,request);assert.deepEqual(calls,[],request)
  }
  const {result:unsure}=await say(start(plan),'He said "it is for Mr. Stone, not Mr. Harris", should I change it?')
  assert.equal(unsure.writing,undefined)
  // A wish that somebody passes on is still a request, and the model decides.
  const {files}=app(t,{route:{action:'revise'},writing:['# Broken heater\n\nThe heater broke.']})
  await execute(chat('My boss said "make it shorter".',{document:letter}),'en',options())
  assert.equal(files.length,1)
})

test('going back after a message in the chat was corrected brings back the message and leaves the letter alone',async t=>{
  const text='Hi Ruth,\n\nI will water your plants next week. Call me at 555-0142.\n\nBest, [Your Name]',textHe='היי רות,\n\nאשקה לך את העציצים בשבוע הבא. הטלפון שלי 03-5550142.\n\nבברכה,\n[השם שלך]'
  const talk=(c,...turns)=>{
    const last=c.messages.pop()
    turns.forEach(([content,answer],i)=>c.messages.push({id:'t'+i,role:'user',mode:'auto',localOnly:true,content,inputWriting:c.writingId},{id:'r'+i,role:'assistant',state:'done',...(typeof answer==='string'?{content:answer}:answer)}))
    c.messages.push(last)
    return c
  }
  const wrote=['Write a message to my neighbour Ruth that I will water her plants.',text],signed=['My name is Noa Levi.',text.replace('[Your Name]','Noa Levi')],called=['My new phone is 555-0188.',signed[1].replace('555-0142','555-0188')]
  const wroteHe=['תכתבי הודעה לשכנה שלי רות שאשקה לה את העציצים',textHe],signedHe=['קוראים לי נועה לוי',textHe.replace('[השם שלך]','נועה לוי')]
  const asked=['How often do ferns need water?','About once a week.']
  for(const [request,turns,expected] of [
    ['Undo the last change',[wrote,signed],text],['Undo that.',[wrote,signed,called],signed[1]],['Undo that.',[wrote,signed,called,['Undo that.',signed[1]]],text],
    ['Show me the original version.',[wrote,signed,called],text],['Go back to the previous version',[wrote,signed,asked],text],
    // The model wrote the text again
    ['Undo the last change',[wrote,['It is in two weeks, not next week.','Hi Ruth,\n\nI will water your plants in two weeks.\n\nBest, Noa']],text],
    ['בטל את השינוי האחרון',[wroteHe,signedHe],textHe],['תחזור לגרסה הקודמת',[wroteHe,signedHe],textHe]
  ])for(const c of [versions(request),chat(request)]){
    const he=/[א-ת]/u.test(request),{calls,files}=app(t),name=request+' after '+turns.at(-1)[0]+(c.writingId?' with a letter':'')
    talk(c,...turns)
    const before=structuredClone(c),result=await execute(c,he?'he':'en',options())
    assert.deepEqual([result.content,result.restoredWriting,result.writing,files,calls],[expected,undefined,undefined,[],[]],name)
    assert.deepEqual(c,before,name)
  }
  // The letter is meant when it changed last, when nothing in the chat changed, and when the request names it.
  for(const [request,turns] of [
    ['Undo the last change',[wrote,signed,['Make the letter warmer.',{content:'The revised document is ready.',writing:{...warmer,id:'v4',parent:'v3'}}]]],
    ['Undo the last change',[wrote]],['Undo the last change',[wrote,asked]],['Go back to the previous letter',[wrote,signed]],['תחזיר את המכתב הקודם',[wroteHe,signedHe]],
    ['Undo that.',[wrote,signed,['Undo that.',text]]]
  ]){
    const {calls}=app(t),c=talk(versions(request),...turns),id=turns.at(-1)[1].writing?.id??'v3',last=c.messages.at(-1)
    last.inputWriting=c.writingId=id
    const result=await execute(c,/[א-ת]/u.test(request)?'he':'en',options())
    assert.equal(result.restoredWriting,id==='v4'?'v3':'v2',request+' after '+turns.at(-1)[0])
    assert.deepEqual(calls,[],request)
  }
})

test('a number alone is answered in the language of the conversation',async t=>{
  for(const [first,locale,answer] of [['תכתוב מכתב המלצה על דנה לוי','en',/אם צריך לשנות את "03-5550142" ל"03-5550199", כתבו "כן"/u],['Write a recommendation for Dana Levi','he',/If “03-5550142” should become “03-5550199”, write “yes”/u]]){
    const {calls}=app(t),c=chat('03-5550199',{document:referenceHe})
    const result=await execute({...c,messages:c.messages.map((m,i)=>i===0?{...m,content:first}:m)},locale,options())
    assert.match(result.content,answer,first)
    assert.deepEqual(calls,[],first)
  }
})

test('a document for children is a new version and the answer says how to go back',async t=>{
  const simple='# Recommendation\n\nDana Levi was a teacher at our school for four years. Moms and dads liked her a lot. You can call me at 555-0142.\n\nRuth'
  for(const [request,document,text,said] of [
    ['Explain it for children.',reference,simple,/I wrote the document again for children\. The earlier version is saved\. To return to it, write “go back”\./u],
    ['תסביר את זה לילדים.',referenceHe,'# המלצה\n\nדנה לוי לימדה אצלנו ארבע שנים. כל הילדים אהבו אותה, וגם ההורים. אפשר להתקשר אליי: 03-5550142.\n\nמיכל',/כתבתי את המסמך מחדש לילדים\. הגרסה הקודמת שמורה\. כדי לחזור אליה כתבו "תחזור לגרסה הקודמת"\./u]
  ]){
    const he=/[א-ת]/u.test(request),{purposes,files}=app(t,{writing:[text]}),c=chat(request,{document}),result=await execute(c,he?'he':'en',options())
    assert.deepEqual([purposes(),files.length,result.writing.parent],[['writing'],1,'v1'],request)
    assert.match(result.content,said,request)
    const way=result.content.match(/[“"]([^”"]+)[”"]/u)[1]
    assert.equal((await execute(next(c,result,way),he?'he':'en',options())).restoredWriting,'v1',request)
  }
})

test('a discount on the whole price is calculated, and the model gets the amounts for a part of it',async t=>{
  const offer={...letter,title:'Offer',body:'Dear Maya,\n\n- Kitchen: $600\n- Hallway: $400\n\n**Total price:** $1,000\n\nKind regards,\nNoa'}
  const offerHe={...referenceHe,title:'הצעת מחיר',body:'שלום מאיה,\n\n- מטבח: 1,800 ש"ח\n- מסדרון: 1,200 ש"ח\n\n**סה"כ:** 3,000 ש"ח\n\nבברכה,\nנועה'}
  for(const [request,document,amounts] of [['Give them a 10% discount.',offer,['$100','$900']],['תן להם 10% הנחה',offerHe,['300 ש"ח','2,700 ש"ח']],['תעשה להם הנחה של עשרה אחוז',offerHe,['300 ש"ח','2,700 ש"ח']]]){
    const {calls,files}=app(t),result=await execute(chat(request,{document}),/[א-ת]/u.test(request)?'he':'en',options())
    for(const amount of amounts)assert.ok(result.writing.body.includes(amount),request+'\n'+result.writing.body)
    for(const line of document.body.split('\n'))assert.ok(result.writing.body.includes(line),request+' lost '+line)
    assert.deepEqual([calls,files.length],[[],1],request)
  }
  const {calls,purposes}=app(t,{writing:['# Offer\n\n'+offer.body.replace('$1,000','$1,000 ($900 if you pay in cash)')]})
  await execute(chat('Give them 10% off if they pay in cash.',{document:offer}),'en',options())
  assert.deepEqual(purposes(),['writing'])
  assert.match(JSON.stringify(calls[0].messages),/\$900/u)
})

test('a chat answer that repeats one line is stopped, tried once more, and never shown',async t=>{
  // Recorded from the local model: one line 46 times.
  const line='- מכנסיים או מכנסיים\n',request='צור רשימת ציוד לסוף שבוע ברומא.',good='- דרכון\n- נעליים נוחות\n- מטען לטלפון\n- מעיל דק'
  const phases=[],calls=[]
  const run=async(content,answers)=>{
    const seen=app(t,{plan:{steps:[{tool:'chat',argument:''}],format:'none',scope:'structure'},route:{action:'chat'}});let turn=0
    const inner=globalThis.everydayInvoke
    globalThis.everydayInvoke=async(op,m,events)=>{
      if(op!=='infer'||m.op!=='generate'||m.purpose!=='chat')return inner(op,m,events)
      calls.push(m)
      const answer=answers[Math.min(turn++,answers.length-1)]
      let written=''
      for(const part of answer.match(/[^\n]*\n|[^\n]+$/gu)){written+=part;events.onmessage(part);if(seen.calls.stopped)break}
      return {type:'done',inputTokens:9,outputTokens:9,text:written}
    }
    phases.length=calls.length=0
    const {content:said,check}=await execute(chat(content),/[א-ת]/u.test(content)?'he':'en',{...options(),phase:text=>phases.push(text)})
    return [said,check].filter(Boolean).join('\n\n')
  }
  const second=await run(request,['- דרכון\n'+line.repeat(46),good])
  assert.ok(second.endsWith(good),second)
  assert.doesNotMatch(second,/מכנסיים/u)
  assert.equal(calls.length,2)
  assert.match(calls[1].messages.at(-1).content,/אותה שורה חזרה שוב ושוב/u)
  assert.ok(phases.some(text=>/ניסיון נוסף/u.test(text)),phases.join())
  // Both answers failed. The good lines are shown, and the answer says that the rest was not usable.
  const both=await run(request,['- דרכון\n- נעליים נוחות\n- מטען לטלפון\n'+line.repeat(46)])
  assert.match(both,/דרכון[\s\S]*נעליים נוחות[\s\S]*מטען/u)
  assert.doesNotMatch(both,/מכנסיים/u)
  assert.match(both.split('\n\n').at(-1),/^התשובה לא שלמה\..*השמטתי את החלק הזה/u)
  const none=await run(request,[line.repeat(46)])
  assert.match(none,/לא הצלחתי לכתוב תשובה שימושית\./u)
  assert.doesNotMatch(none,/מכנסיים/u)
  // Text that repeats on purpose is shown as it is, after one call.
  for(const [content,answer] of [
    ['Write a short song about rain.','Rain, rain, go away\nRain, rain, go away\nRain, rain, go away\nCome again another day'],
    ['Write a Python list with ten zeros, one per line.','```python\nzeros=[\n'+'  0,\n'.repeat(10)+']\n```'],
    ['Make a sign-up form with six lines.','Name: ____________\n'.repeat(6).trim()],
    ['Make a table for five cleaning visits.','| Visit | Price |\n| --- | --- |\n'+'| Cleaning | $50 |\n'.repeat(5).trim()],
    ['Write "I will not be late." 20 times.','I will not be late.\n'.repeat(20).trim()]
  ]){
    // Another sentence may stand above the answer, but nothing of it is missing.
    const shown=await run(content,[answer])
    assert.ok(shown.endsWith(answer),content+'\n'+shown)
    assert.equal(calls.length,1,content)
  }
})

test('a plan that names one step four times still starts the program that was asked for',async t=>{
  const four={steps:Array.from({length:4},()=>({tool:'project',argument:''})),format:'none',scope:'structure'}
  const {purposes}=app(t,{plan:four,route:{action:'chat'}})
  await assert.rejects(execute(chat('תכתוב לי סקריפט קטן בפייתון שמשנה שמות של תמונות לפי תאריך.'),'he',options()))
  assert.ok(!purposes().includes('chat')&&!purposes().includes('writing'),purposes().join())
  // Words that name no program do not start one.
  const other=app(t,{plan:four,route:{action:'chat'}})
  assert.ok((await execute(chat('Tell me about the history of bread.'),'en',options())).content.endsWith('Here is the answer.'))
  assert.ok(!other.purposes().includes('project'))
})

test('a missing earlier file is reported instead of a false success',async t=>{
  const {calls}=app(t,{saved:id=>id!=='v2'})
  await assert.rejects(execute(versions('Undo that.'),'en',options()),/undo_unavailable/)
  assert.deepEqual(calls,[])
})

test('the change after going back starts from the earlier version only',async t=>{
  const {calls,purposes}=app(t,{writing:['# Broken heater\n\nDear Tom,\n\nCould you help us with the heater?\n\nNoa']})
  const result=await execute(versions('Change the tone to be more friendly.','v1'),'en',options()),prompt=JSON.stringify(calls[0].messages)
  assert.deepEqual(purposes(),['writing'])
  assert.equal(result.writing.parent,'v1')
  assert.match(prompt,/Please send a technician this week/)
  assert.doesNotMatch(prompt,/Make it shorter|Make it warmer|Hi Tom/)
})

test('a decision that only says that the document is ready is a change',async t=>{
  // Recorded: this came back as a chat answer, and nothing had changed.
  const {purposes}=app(t,{route:'The updated document is ready.',writing:['# Broken heater\n\nDear Mr. Thompson,\n\nThe heater stopped working on Monday, and the baby is cold. Please send a technician this week.\n\nKind regards,\nNoa']})
  const result=await execute(chat('And the baby is cold.',{document:letter}),'en',options())
  assert.deepEqual(purposes(),['route','writing'])
  assert.match(result.writing.body,/the baby is cold/u)
  const other=app(t,{route:'I am not sure.'})
  assert.equal((await execute(chat('And the baby is cold.',{document:letter}),'en',options())).writing,undefined)
  assert.deepEqual(other.purposes(),['route','chat'])
  // Recorded: "The document was created as a PDF file" went on over several lines, and the chat then
  // said that no PDF can be made. A question about the letter stays a question.
  const said='המסמך מוכן.  \nהמסמך נוצר כקובץ PDF ומכיל את המכתב לבעל הדירה.  \n\nאם תרצה שאעזור לך לערוך או לשלוח את הקובץ, אשמח לעזור.'
  for(const [request,expected] of [['תייצאי את המכתב לקובץ PDF לפגישה מחר.','writing'],['המכתב מוכן?','chat']]){
    const {purposes}=app(t,{route:said,writing:['# '+letter.title+'\n\n'+letter.body]})
    const result=await execute(chat(request,{document:letter}),'he',options())
    assert.deepEqual(purposes(),['route',expected],request)
    assert.equal(!!result.writing,expected==='writing',request)
  }
})

test('questions and new work next to a document do not change it',async t=>{
  for(const [request,expected] of [
    ['What is the first item in the letter?',['chat']],['Is the tone polite?',['chat']],['מה כתוב בפסקה הראשונה?',['chat']],
    ['Make a small table comparing tea and coffee.',['chat']],['הכן לוח אימונים שבועי למתחילים.',['chat']],
    ['Convert 5 kilometers to miles.',['route','chat']],['תודה, זה מצוין!',[]],['זה בשביל נועה או בשביל דנה?',['chat']],['לא צריך לשנות את התאריך.',[]],
    ['Write a letter to the bank about a wrong charge.',['writing']],['כתוב מכתב לבנק על חיוב שגוי.',['writing']],
    ['Write a letter to the bank about a wrong charge. It should be short and polite.',['writing']],['כתוב מכתב לבנק. הוא צריך להיות קצר.',['writing']]
  ]){
    const {purposes}=app(t,{writing:['# Wrong charge\n\nDear bank, there is a wrong charge on my account.']})
    const result=await execute(chat(request,{document:letter}),'en',options())
    assert.deepEqual(purposes(),expected,request)
    assert.equal(result.writing?.parent,undefined,request)
  }
})

test('a new text about the selected document gets that document to work from',async t=>{
  for(const [request,expected] of [
    ['Write a letter that answers this letter.','writing'],['Write a short report based on this letter.','writing'],['כתוב מכתב תשובה למכתב הזה.','writing'],
    ['Write a summary of this letter.','chat'],['Make a table of the main points of this letter.','chat'],['כתוב סיכום של המכתב הזה.','chat']
  ]){
    const {purposes,calls}=app(t,{writing:['# Reply\n\nDear Noa, a technician will come on Tuesday.']})
    const result=await execute(chat(request,{document:letter}),'en',options())
    assert.deepEqual(purposes(),[expected],request)
    assert.match(JSON.stringify(calls[0].messages),/The heater stopped working on Monday/,request)
    assert.equal(result.writing?.parent,undefined,request)
  }
  // A letter to someone else has nothing to do with it.
  const {calls}=app(t,{writing:['# Wrong charge\n\nDear bank, there is a wrong charge on my account.']})
  await execute(chat('Write a letter to the bank about a wrong charge. It should be short.',{document:letter}),'en',options())
  assert.doesNotMatch(JSON.stringify(calls[0].messages),/The heater stopped working on Monday/)
})

test('an answer to a letter is not lost because its title is missing',async t=>{
  // Recorded often: the answer begins with its greeting. It is finished, so only its title is asked for.
  const reply='Dear Noa,\n\nThank you for your letter about the heater. A technician will come on Monday between 14:00 and 16:00. Please call me if this does not suit you.\n\nKind regards,\nMr. Thompson'
  const {calls,files}=app(t,{writing:[reply,'"Answer about the heater"']})
  const {writing}=await execute(chat('Write a letter that answers this letter.',{document:letter}),'en',options())
  assert.deepEqual([writing.title,writing.body,writing.parent],['Answer about the heater',reply,undefined])
  assert.equal(calls.filter(call=>call.purpose==='writing').length,2)
  assert.equal(files.length,1)
  // A few words without a title are still no document.
  app(t,{writing:['I will do that.']})
  await assert.rejects(execute(chat('Write a letter that answers this letter.',{document:letter}),'en',options()),/writing_title/)
})

test('plans, tables, conversions and short texts are answered in the chat',async t=>{
  const requests=[
    ['Give me a three-day plan for learning to juggle.','en'],['Make a small table comparing tea and coffee: caffeine, taste, price.','en'],
    ['Convert 5 kilometers to miles and show the steps.','en'],['Create a cleaning schedule for a shared flat.','en'],
    ['Build a sentence with the word perseverance.','en'],['Develop a strategy for saving money on groceries.','en'],
    ['Write a short story about a lighthouse.','en'],['Create a list of Python books for beginners.','en'],
    ['Draw up a small table of the planets with their size.','en'],['Draw a table with three columns: day, task and time.','en'],['Sketch out a plan for my week.','en'],['צייר לי טבלה של כוכבי הלכת.','he'],
   ['What is a good app for tracking expenses?','en'],
    ['תן לי תוכנית לשלושה ימים ללימוד ג׳אגלינג.','he'],['הכן טבלה קטנה שמשווה בין תה לקפה.','he'],['המר 5 קילומטרים למיילים.','he'],
    ['בנה משפט עם המילה התמדה.','he'],['פתח אסטרטגיה לחיסכון בקניות.','he'],['צור עשר שאלות לראיון עבודה.','he']
  ]
  const more={...program,format:'docx',steps:[...program.steps,{tool:'draw',argument:''},{tool:'inspect',argument:''},{tool:'writing',argument:''}]}
  for(const [plan,calls] of [[program,['orchestrate','chat']],[more,['orchestrate','chat']],[invalid,['orchestrate','chat']]])for(const [request,locale] of requests){
    const {purposes,files}=app(t,{plan})
    const result=await execute(chat(request),locale,options())
    // After an invalid plan the model may be asked a second time. It names a program again.
    assert.deepEqual(purposes().filter(p=>plan!==invalid||p!=='route'),calls,request)
    assert.equal(result.version,undefined,request)
    assert.deepEqual(files,[],request)
  }
})

test('a request that names a file format gets that file and no program',async t=>{
  for(const [request,format] of [
    ['Write a packing list in Word.','docx'],['Make a sign-up sheet for the garden day as a Word document.','docx'],['Make a quiz about birds as a PDF.','pdf'],
    ['Create a registration form in Word.','docx'],['Make a printable board game as a PDF.','pdf'],['תכין חידון על ציפורים כקובץ PDF.','pdf'],['תכין לי טופס הרשמה בוורד.','docx']]){
    const {purposes,files}=app(t,{writing:['# One page\n\nThe text of the page.']})
    const result=await execute(chat(request),/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual(purposes().filter(p=>p!=='orchestrate'),['writing'],request)
    assert.equal(result.writing.format,format,request)
    assert.equal(files.length,1,request)
  }
  // A program that works with such files is still a program, and "in a word" names no file.
  for(const text of ['Create a program that converts Word to PDF.','Write a Python script that merges PDF files.','Build an app that exports to PDF.','Make something that turns my notes into PDF.',
    'כתוב תוכנית שממירה וורד ל-PDF.','כתוב תוכנית שמחשבת ממוצע של מספרים.'])assert.notEqual(requestWords(text).software,'none',text)
  for(const text of ['תכין לי תוכנית שתעזור לי לישון טוב יותר.','תכין תוכנית שמתאימה למתחילים בריצה.'])assert.equal(requestWords(text).software,'none',text)
  const {purposes,files}=app(t)
  await execute(chat('In a word, what is love?'),'en',options())
  assert.equal(purposes().at(-1),'chat')
  assert.deepEqual(files,[])
})

test('a text that never ends is asked for once more, and the message is about the text',async t=>{
  const request='Write a letter to our landlord about the heater.',endless={text:'The heater is broken. '.repeat(40),truncated:true}
  const second=app(t,{writing:[endless,'# The heater\n\nDear Mr. Thompson,\n\nThe heater is broken.\n\nNoa']})
  assert.equal((await execute(chat(request),'en',options())).writing.title,'The heater')
  assert.match(second.calls.filter(call=>call.purpose==='writing')[1].messages[0].content,/became too long and repeated itself/u)
  const never=app(t,{writing:[endless]})
  await assert.rejects(execute(chat(request),'en',options()),/writing_model_limit/)
  await assert.rejects(execute(chat('Make it warmer.',{document:letter}),'en',options()),/writing_model_limit/)
  assert.deepEqual(never.files,[])
})

test('requests for software still start a program',async t=>{
  for(const [request,extra] of [
    ['Make a calculator app.'],['Create a website for my bakery.'],['Build a to-do list app with local storage.'],['Code a tic-tac-toe game.'],
    ['Write a Python script that renames my photos by date.'],['Build a habit tracker and write a report about it.'],
    ['Build a tool that converts units.'],['Please help me build a small budget tracker.'],['עזור לי לבנות סקריפט שמסדר קבצים.'],['אשמח אם תסייע לי ליצור אתר למאפייה.'],
    ['בנה מחשבון פשוט.'],['צור אתר למאפייה שלי.'],['כתוב סקריפט בפייתון שמשנה שמות של תמונות.'],['תבנה לי אפליקציה לניהול משימות.'],
    // Other languages are left to the model.
    ['Crea una calculadora sencilla.'],
    // An existing project or the build mode decides by itself.
    ['Make a small table with the totals.',{project:true}]
  ]){
    const {purposes}=app(t)
    await assert.rejects(execute(chat(request,extra),'en',options()),undefined,request)
    assert.ok(!purposes().includes('chat')&&!purposes().includes('writing'),request+' '+purposes())
  }
})

test('when the words are unclear, two decisions must agree on a program',async t=>{
  for(const [request,route,program] of [
    ['Make a small game where I guess a number.','project',true],['Create a portfolio page with three projects.','build',true],
    ['Write a script for a two minute toast at a wedding.','chat',false],['צור דף תיק עבודות עם שלושה פרויקטים.','project',true]
  ]){
    const {purposes}=app(t,{route:{action:route}})
    const work=execute(chat(request),'en',options())
    if(program)await assert.rejects(work,undefined,request)
    else await work
    assert.deepEqual(purposes().slice(0,2),['orchestrate','route'],request)
    assert.equal(purposes().includes('chat'),!program,request)
  }
})

test('a short reply can still accept a program that was proposed before',async t=>{
  for(const [reply,offer,program] of [
    ['Please do.','I can build a small habit tracker app for you. Shall I?',true],['כן.','אני יכול לבנות אפליקציה קטנה למעקב. להתחיל?',true],
    ['Please do.','I can list three recipes with rice. Shall I?',false]
  ]){
    const {purposes}=app(t,{plan:invalid,route:{action:'build'}}),c=chat(reply)
    c.messages.unshift({id:'a',role:'user',mode:'auto',content:'I want to keep going with my habits.'},{id:'b',role:'assistant',state:'done',content:offer})
    const work=execute(c,'en',options())
    if(program)await assert.rejects(work,/started_program/,reply)
    else await work
    assert.equal(purposes().includes('build'),program,offer)
  }
})

test('a finished text is printed once more when the PDF printer does not start in time',async t=>{
  const pdf={...letter,format:'pdf',name:'Broken heater.pdf'}
  for(const reason of ['studio_document_timeout','studio_document_render']){
    let attempts=0
    const {purposes,files}=app(t,{writing:['# Broken heater\n\nThe heater is broken.'],print(){if(++attempts===1)throw reason}})
    const result=await execute(chat('Make it shorter.',{document:pdf}),'en',options())
    assert.deepEqual(purposes(),['writing'])
    assert.equal(attempts,2)
    assert.equal(files.length,1)
    assert.equal(result.writing.parent,'v1')
  }
  // Other failures and a second timeout are reported. The earlier version stays selected.
  for(const [reason,expected] of [['studio_storage_full',1],['studio_document_timeout',2]]){
    let attempts=0
    const {files}=app(t,{writing:['# Broken heater\n\nThe heater is broken.'],print(){attempts++;throw reason}})
    const c=chat('Make it shorter.',{document:pdf})
    await assert.rejects(execute(c,'en',options()),error=>(error.message??error)===reason)
    assert.equal(attempts,expected,reason)
    assert.deepEqual(files,[])
    assert.equal(c.writingId,'v1')
  }
})

test('the wording rules separate changes, questions, everyday texts and software',()=>{
  for(const text of ['Shorter.','A bit warmer.','Fix the typos.','Remove the last sentence.','Rewrite it in simpler words.','Turn the main points into a list.',
    'The ending should be stronger.','Would you mind changing the order of the items in the list?','Could you adjust the language to sound less corporate?',
    'Swap out “project” for “initiative” in the second paragraph.','Thanks! Please add a note about parking at the end.','Two things\nmake the opening warmer\nadd my phone number','I want the title shorter.','אשמח אם תערוך את הפתיחה.','תודה על המסמך – תוכל לערוך את הכתובת?','Make the letter a little shorter and warmer.','Mention our website.','Make the website section longer.','Write it in Hebrew.','שכתב את המסמך כך שיהיה קצר יותר.','Is there a typo? Fix it.','יותר קצר.','תרגם אותו לאנגלית.','תמחק את המשפט האחרון.','הכותרת צריכה להיות קצרה יותר.','תחתום בשם נועה לוי.',
    'The rent should be four thousand five hundred.','Our phone number has to come first.','שכר הדירה צריך להיות ארבעת אלפים וחמש מאות.','הפגישה אמורה להתחיל בשש.','Say that the suitcase was blue with a red strap.','Tell them that we arrive late.','תכתוב שהמזוודה הייתה כחולה.','תגיד שאני עובד עד 17:00.','Prepare a Hebrew Word copy of this memo. Do not change any numbers.','Give me a shorter version.','I need a Hebrew version of this.','הכן גרסה קצרה יותר.','אפשר להכין עותק בעברית של המזכר הזה?',
    'Make a table of the costs and add it to the letter.','Write a new opening paragraph. Make it warmer.','הכן טבלה של העלויות והוסף אותה למכתב.'])
    assert.equal(documentChange(text),true,text)
  for(const text of ['What does it say about the budget?','Keep it up!','Leave it as it is.','That is too bad.','I want the recipe for pancakes.','Would you mind explaining the second paragraph?','Thanks for sending the letter—it arrived just in time.','Is it too long?','Thanks, that is great!','How do I shorten a pair of jeans?','Delete it.',
    'How long should the letter be?','When should the meeting start?','What should the rent be?','מתי הפגישה צריכה להתחיל?','כמה שכר הדירה צריך להיות?','Say that again.','Say that in French.','תכתוב שיר על הים.','תגיד שלום.','Make the app.','Now make the website for it.','תעשה את האפליקציה.','Translate this sentence to French: The train is late.','Write another letter to the bank.','Create a cleaning schedule.','Add 5 and 7.',
    'Summarize this article: The council met. Use the side door. Add more light. Close the gate. Keep it clean. The end was late.',
    'מה כתוב בפסקה הראשונה?','הוא ארוך מדי?','תודה, זה מצוין!','כתוב מכתב לבנק.','תרגם לצרפתית: הרכבת מאחרת.',
    'Show me the previous version.','Create a mobile version of my website.','Make a web page version of this letter.','Write a summary of this letter.','הראה לי את הגרסה הקודמת.','כתוב נוסח לברכה.',
    'Create a workout plan and make it easy to follow.','Write an email to my boss. Make it friendly.','Build a small budget app. Make it simple.','הכן תוכנית אימונים שבועית. תעשה אותה קלה.','הכן טבלה של העלויות. הוסף עמודה לסך הכול.'])
    assert.equal(documentChange(text),false,text)
  for(const [text,software,reading] of [
    ['Write a report about our website.','none',true],['Create a list of apps for runners.','none',true],['Explain what a command line tool is.','none',false],
    ['Create a workout program for beginners.','none',true],['Write a website description for my bakery.','none',true],['Make a Python study plan.','none',true],['Make a meal plan app.','named',false],['Make a quiz app about planets.','named',false],['Fix the bug in this script.','possible',false],['Create a script that lists duplicate files.','named',false],['Write a script for a two minute toast.','possible',false],['Make a small game where I guess a number.','possible',false],
    ['כתוב דוח על האתר שלנו.','none',true],['הכן תוכנית אימונים למתחילים.','none',true],['הכן תוכנית לימוד בפייתון.','none',true],['בנה אתר מתכונים.','named',false],['כתוב תיאור אתר למאפייה.','none',true],['כתוב תוכנית בפייתון שסופרת מילים.','named',false],['How do I build a website?','none',false],['Is there a way to get an app built for my bakery?','none',false],
    ['It would be great to have an app built for my bakery.','possible',false]
  ]){
    const words=requestWords(text)
    assert.deepEqual([words.software,words.text],[software,reading],text)
  }
  assert.equal(requestWords('Crea una calculadora sencilla.'),undefined)
  for(const [text,question] of [['Do you like it?',true],['Is it polite?',true],['Which one is shorter?',true],['Please do.',false],['Have a look at it and fix the typos.',false],['כן.',false],['מתי זה קרה?',true],['יש טעות בשורה השנייה.',false],['יש תאריך במכתב?',true]])
    assert.equal(requestWords(text).question,question,text)
})

test('the letter as a PDF is a copy of the letter and needs no model',async t=>{
  for(const [request,document] of [['Save the letter as a PDF.',letter],['Can you save this letter as a PDF for my records?',letter],['I need the letter as a PDF.',letter],['Please make a PDF of the letter.',letter],['Export the letter as a PDF file so that I can print it.',letter],
    ['תשמרי את המכתב כ-PDF.',hebrewLetter],['אני צריכה את המכתב כ-PDF',hebrewLetter],['תכיני מהמכתב קובץ PDF.',hebrewLetter],['אפשר לשמור את המכתב כ-PDF בשביל הארכיון שלי?',hebrewLetter],['תודה, תייצאו את המכתב לקובץ PDF',hebrewLetter]]){
    const {purposes,files}=app(t,{writing:['I do not have the capability to generate PDFs.']}),c=chat(request,{document})
    const {writing}=await execute(c,/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual([purposes(),files.length,writing.format,writing.title,writing.body],[[],1,'pdf',document.title,document.body],request)
  }
  // Everything else is for the model: another wish, another text, a question and a version that is not the open one.
  for(const request of ['Save the letter as a PDF and make it shorter.','Save the letter as a PDF, with "Copy for the file" at the top.','Save the old letter as a PDF.','Save the first letter as a PDF.','How do I save the letter as a PDF?','Do not save the letter as a PDF.','Write a letter and save it as a PDF.','Save the letter to the bank as a PDF.',
    'תשמרי את המכתב כ-PDF ותקצרי אותו','תשמרי את המכתב הישן כ-PDF','איך אני שומרת את המכתב כ-PDF?','אל תשמרי את המכתב כ-PDF','אני צריכה מכתב כ-PDF'])assert.equal(savedKind(request),undefined,request)
})

test('"the letter" is only the open document when that is the letter',()=>{
  const said=content=>({role:'user',content}),made=(id,title,parent)=>({role:'assistant',state:'done',content:'Your document is ready.',writing:{id,title,body:'x',format:'docx',...(parent?{parent}:{})}})
  for(const [expected,open,...messages] of [
    [true,'2',said('Write a letter to my landlord'),made('1','Heating'),said('Make it shorter'),made('2','Heating','1'),said('Save the letter as a PDF.')],
    [true,'2',said('Write a letter to my landlord'),made('1','Heating'),said('Write a letter to the bank'),made('2','Card'),said('Save the letter as a PDF.')],
    [true,'1',said('תכתבי לי מכתב לבעל הדירה'),made('1','חימום'),said('תשמרי את המכתב כ-PDF')],
    [false,'2',said('Write a letter to my landlord'),made('1','Heating'),said('Write an invitation for Friday as a Word file'),made('2','Party'),said('Save the letter as a PDF.')],
    [false,'1',said('Write a message to my tenants and save it as a Word file'),made('1','Water'),said('Write a message to my sister that I am late'),{role:'assistant',state:'done',content:'Hi'},said('Save the message as a PDF.')],
  ])assert.equal(savesOpenText(messages,messages.map(m=>m.writing).find(w=>w?.id===open)),expected,messages.at(-1).content+open)
  assert.equal(savesOpenText([said('Save the letter as a PDF.')],undefined),false)
})

test('after another letter in the chat the program does not decide which one is saved',()=>{
  const said=content=>({id:content,role:'user',mode:'auto',content}),answer=(content,writing)=>({id:'a'+content.slice(0,20),role:'assistant',state:'done',content,...(writing?{writing}:{})}),open={...letter,id:'one'}
  const saves=(turns,request)=>savesOpenText([said('Write a letter to my landlord that the heating is broken.'),answer('Your document is ready.',open),...turns,said(request)],open)
  // The model reads the conversation, the program would take the old letter.
  for(const [question,reply] of [['Please correct my letter: Dear aunt Rose, thank you for the cakes. Nora','Dear aunt Rose, thank you for the cake. Nora'],['Here is my own letter:\n\nDear aunt Rose,\n\nthank you for the cake.','That is a warm letter.'],
    ['How would the letter sound in French?','Cher Monsieur Price,\n\nle chauffage est en panne.'],['How do I thank my aunt?','For example:\n\nDear Rose,\n\nthank you for the cake.'],['תתקני את המכתב שלי: דודה רות היקרה, תודה על העוגות. נועה','דודה רות היקרה, תודה על העוגה. נועה']]){
    assert.equal(saves([said(question),answer(reply)],'Save the letter as a PDF.'),false,question)
    assert.equal(saves([said(question),answer(reply)],'שמרי את המכתב כ-PDF'),false,question)
  }
  // Praise, thanks, a side question and a version that was undone do not count.
  for(const [question,reply,writing] of [['The letter is great, thank you!','You are welcome.'],['Thanks!','The document is ready.'],['What is the weather like tomorrow?','I cannot see the weather here.'],['Make the letter shorter.','The revised document is ready.',{...letter,id:'two',parent:'one'}]])
    assert.equal(saves([said(question),answer(reply,writing)],'Save the letter as a PDF.'),true,question)
})

test('a letter in which the person declines something is no refusal of the model',()=>{
  for(const [request,text] of [['תכתבי מכתב ללקוח שאין לי אפשרות לספק את ההזמנה השבוע','אין לי אפשרות לספק את ההזמנה השבוע.\n\nבברכה,\nנועה'],['תכתוב מכתב לבית הספר שאין לנו אפשרות להכין עוגה למסיבה','לצערי אין לי אפשרות להכין עוגה למסיבה.'],['תכתבי מכתב לוועד הבית שאין לי את היכולת לעזור בניקיון','אין לי את היכולת לעזור בניקיון החצר.'],
    ['Write a letter to my client that I do not have the option to provide the goods this week.','I do not have the option to provide the goods this week.'],['Write a letter to my boss that I don’t have the ability to do this alone.','I do not have the ability to do this alone.']])assert.equal(refuses(text,request),false,request)
  for(const [request,text] of [['תכתבי מכתב לבעל הדירה שהחימום לא עובד','אין לי אפשרות לכתוב מכתב כזה.'],['Write a letter to my landlord that the heating is broken.','I do not have the ability to write this letter.']])assert.equal(refuses(text,request),true,request)
})
