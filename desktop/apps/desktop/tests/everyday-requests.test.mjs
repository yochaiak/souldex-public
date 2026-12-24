import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'
import {briefChange,documentChange,mayBeProgram,onlyStates,onlyStyle,requestWords} from '../src/chat/requestWords.ts'
import {changedNumbers,keepNumbers as keepNumbersFor,splitDocument,titleAfter} from '../src/chat/writingFormat.ts'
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
    ['Less formal.','en'],['Too long, please trim.','en'],['Can you make it more polite?','en'],['Sign it with my name, Noa Levi.','en'],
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
  assert.deepEqual(missing.purposes(),['orchestrate','writing','writing'])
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
    'הרבה יותר טוב.','זה יותר טוב, תודה.','זה צריך להספיק.','נראה טוב.','מושלם, תודה!']
  for(const request of [...praise,'Thanks!','Thank you so much!','תודה רבה!']){
    const {files,purposes}=app(t,{route:{action:'revise'},writing:['# Broken heater\n\nNobody asked for this text.']})
    const result=await execute(chat(request,{document:letter}),/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual([files,purposes(),result.writing],[[],['chat'],undefined],request)
  }
  // After a chat answer it can accept what was offered there, so the model decides.
  for(const request of praise){
    const {purposes}=app(t,{route:{action:'chat'}}),c=chat(request,{document:letter})
    c.messages.splice(-1,0,{id:'q',role:'user',content:'Is anything missing?'},{id:'a',role:'assistant',content:'You could add your phone number.'})
    await execute(c,/[א-ת]/u.test(request)?'he':'en',options())
    assert.deepEqual(purposes(),['route','chat'],request)
  }
  for(const request of ['I like it shorter.','I like the letter shorter.',"I'd like it shorter.",'I like the tone but make it shorter.','I like it. More formal.','It must be perfect.','Much shorter.','Thanks, now make it shorter.',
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

  const talk=app(t,{chat:{start:'1. ספר טוב.\n2. ',endless:'כרטיס. '}}),answer=await execute(chat('תן לי רעיונות למתנה לאבא.'),'he',options())
  assert.equal(answer.content.split('\n\n').at(-1),'המודל המקומי התחיל לחזור על עצמו, ולכן עצרתי אותו כאן.')
  assert.ok(talk.calls.at(-1).written<3000)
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
})

test('questions and new work next to a document do not change it',async t=>{
  for(const [request,expected] of [
    ['What is the first item in the letter?',['chat']],['Is the tone polite?',['chat']],['מה כתוב בפסקה הראשונה?',['chat']],
    ['Make a small table comparing tea and coffee.',['chat']],['הכן לוח אימונים שבועי למתחילים.',['chat']],
    ['Convert 5 kilometers to miles.',['route','chat']],['תודה, זה מצוין!',['chat']],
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
  // Recorded twice in a row: the answer begins with its greeting.
  const reply='Dear Noa,\n\nThank you for your letter about the heater. A technician will come on Monday between 14:00 and 16:00. Please call me if this does not suit you.\n\nKind regards,\nMr. Thompson'
  const {calls,files}=app(t,{writing:[reply,reply,'"Answer about the heater"']})
  const {writing}=await execute(chat('Write a letter that answers this letter.',{document:letter}),'en',options())
  assert.deepEqual([writing.title,writing.body,writing.parent],['Answer about the heater',reply,undefined])
  assert.equal(calls.filter(call=>call.purpose==='writing').length,3)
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
