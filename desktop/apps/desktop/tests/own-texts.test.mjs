import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

// A letter, an invitation or a list is copied and sent. Nothing may be added to
// it. A text that informs about the world keeps the warning. Both sides are
// tested here, with an invented model, through the real agent.
const compiler=await rolldown({platform:'node',input:'own',plugins:[{
  name:'own',resolveId(id){if(id==='own')return '\0own';if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){
    if(id==='\0own')return ['agent','writingRun','writingFormat','ownText','documentContext'].map(name=>'export * from '+JSON.stringify(process.cwd()+'/src/chat/'+name+'.ts')).join('\n')
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message,events})=>globalThis.ownInvoke(op,message,events)'
  }
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {execute,exportSource,givenTitle,ownTextContext,ownTextTurn,readableAnswer}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const he='זהו הסבר לפי הידע הזמין לי במצב מקומי. לא הצלחתי לאמת את הפרטים באופן עצמאי.'
const en='This is my best explanation from the available local knowledge. I could not independently verify the details.'
const marks=/\(פרט שלא אומת\)|\(unverified detail\)/u
const times=(text,part)=>text.split(part).length-1
const warned=text=>times(text,he)+times(text,en)
const hebrew=text=>/[א-ת]/u.test(text)
// Both contain amounts, which the review marks inside an answer about the world.
const facts={he:'רוב המבוגרים צריכים 7 עד 9 שעות שינה בלילה. ב-1953 זה נבדק בפעם הראשונה.',en:'Most adults need 7 to 9 hours of sleep a night. It was first measured in 1953.'}

function model(t,answer={}){
  const calls=[],files=[]
  globalThis.isTauri=true
  globalThis.ownInvoke=async(op,m,events)=>{
    if(op==='studio'&&m.op==='capabilities')return {platform:'fixture',version:'1',tools:{localChat:true,project:true,preview:true}}
    if(op==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(op==='studio'&&m.op==='write_document'){files.push(m);return {name:'draft.'+m.format,bytes:540,hash:'a'.repeat(64)}}
    if(op==='studio'&&m.op==='verify_document')return {matches:true}
    if(op==='infer'&&m.op==='models')return {models:['fixture']}
    assert.equal(op+' '+m.op,'infer generate')
    calls.push(m)
    const asked=m.messages.at(-1).content,lang=hebrew(asked)?'he':'en'
    let text=m.purpose==='orchestrate'?JSON.stringify({steps:[{tool:'writing',argument:''}],format:'none',scope:'structure'}):
      m.purpose==='route'?JSON.stringify({scope:'structure',goal:'',action:'chat'}):
      answer[m.purpose]??(m.purpose==='writing'?(lang==='he'?'# כותרת\n\n':'# A title\n\n'):'')+facts[lang]
    if(typeof text==='function')text=text(calls.filter(call=>call.purpose===m.purpose).length,m)
    if(typeof text==='string')events?.onmessage?.(text)
    return typeof text==='string'?{type:'done',inputTokens:9,outputTokens:9,text}:text
  }
  t.after(()=>{delete globalThis.ownInvoke;delete globalThis.isTauri})
  return {calls,files,purposes:()=>calls.map(call=>call.purpose)}
}
let count=0
const id=()=>'m'+ ++count
const fresh=()=>({id:'owner',model:'fixture',policy:'off',versions:[],messages:[]})
async function ask(c,content,extra={}){
  const live={...c,messages:[...c.messages,{id:id(),role:'user',mode:'auto',localOnly:true,content,...(c.writingId?{inputWriting:c.writingId}:{})}]}
  const shown=[]
  const result=await execute(live,hebrew(content)?'he':'en',{signal:new AbortController().signal,phase(){},delta(part){shown.push(part)},...extra})
  const {content:text,writing,factualAudit,check,restoredWriting}=result
  return {result,shown:shown.join(''),c:{...live,messages:[...live.messages,{id:id(),role:'assistant',state:'done',content:text,writing,factualAudit,check,...(restoredWriting?{undo:true}:{})}],...(writing||restoredWriting?{writingId:writing?.id??restoredWriting}:{})}}
}

const own=[
  'Write a message to my landlord. The heating is broken.','Write an invitation to our street party on Sunday.','I need a short toast for my colleague Martin.',
  'Letter to the bank: my card was stolen.','Shopping list for a picnic for ten people.','Write a birthday card for my aunt, she is a doctor.',
  'Write a text to my sister that I am ill and cannot come.','Notice for the hallway: the water is off tomorrow.','write my mom something nice for her birthday',
  'Write an ad for my old bike.','Write a reminder that the rent is due on Friday.','Write a short speech for the opening of our garden.',
  'Write an email to the tax office that I sent my form on 3 March.',
  'תכתוב הודעה לבעל הבית שהחימום לא עובד','תכתבי לי הזמנה למסיבת הרחוב ביום ראשון','אני צריכה ברכה לדודה שלי, היא רופאה',
  'שלט ללובי: מחר אין מים','תכתבו לנו נאום קצר לפתיחת הגינה','תכין לי רשימת קניות לפיקניק של עשרה אנשים','תנסח מודעה למכירת האופניים שלי',
  'תכתבי הודעה למורה שהבת שלי חולה ולא תבוא מחר','תכתוב לאחותי שאני מאחר','תזכורת לדיירים לשלם ועד בית עד יום שישי',
  'תכתבי הודעה למנהלת שלי שאני לא באה היום כי יש לי מיגרנה',
  'Tell my landlord in a polite way that I\'m moving out at the end of March','Write a review for our plumber, he came on a Sunday','Letter to the council asking for a bench on Mill Road',
  'Write a short note to go with flowers for my mother in law','Make an ad: babysitter, 17, first aid course, weekends','Can I get a few lines for my sister\'s birthday card?',
  'תכתבי בשמי לרופאת המשפחה שאני צריכה הפניה לפיזיותרפיה','אני צריך להודיע לדיירים שמחר אין חשמל, תנסח','תכתוב לדודה מרים תודה על הסוודר','תכתוב לי ספיץ\' לחתונה של אחי',
]
const world=[
  'How much sleep does an adult need?','What is the right dose of ibuprofen for a child?','Is it legal to record a phone call?','Tell me about the history of Rome.',
  'Write a post about vitamin D.','Write a page about recycling for our residents.','Write a message to my sister about what to do when a baby has a fever.',
  'Write a notice for the lobby about how to treat burns.','Write a message to my tenant that he must leave within 30 days by law.','Write an article about sleep.',
  'Write a text for my friend explaining how interest rates work.','What should I write to my landlord? What are my rights?',
  'כמה שעות שינה צריך מבוגר?','תכתבי לי מה המינון של נורופן לילד ששוקל 14 קילו','תכתבו לנו הסבר קצר למה הירח משנה צורה','תכתבי לי מה החוק אומר על פיצויי פיטורים',
  'תכתוב פוסט על היתרונות של ויטמין D','תכתבי ברכה לסבא שלי ותסבירי בה איך מורידים לחץ דם גבוה','תכתבי הודעה להורים על כינים ואיך מטפלים בהן',
  'תכתבו שלט על עזרה ראשונה בכוויות','תכתוב הודעה לשכן שהחוק מחייב אותו לשלם חצי מהגדר','מה כדאי לכתוב לביטוח הלאומי? מה הזכויות שלי?',
  'תכתבי לי סיכום על מלחמת יום הכיפורים',
  // Harmless kinds of text that state facts all the same.
  'A gym sign with the recommended heart rate for each age','Message to my running group with a training plan for a marathon','Post: do you really need two litres of water a day?','Post: five reasons to quit smoking',
  'Write an email to staff about their right to breaks','A letter to my tenant explaining when I can keep the deposit','Write a caption with the real height of the Eiffel Tower',
  'Write a message to a friend with the best treatment for a sprained ankle','An invitation to a walking tour of Jerusalem with an explanation of the gates','Pool sign with CPR steps',
  'מודעה לחנות שלי שכותבת שהתה שלנו מוריד סוכר בדם','תכתבי פוסט: חמש סיבות להפסיק לעשן','הודעה לקבוצת הריצה עם תוכנית אימונים למרתון','תכתוב לי הודעה ללקוח אם מגיע לו החזר מס',
  'ברכה לחנוכה עם הסיפור ההיסטורי','תכתבי הודעה לאחותי מה הסיכונים בניתוח קיסרי',
]

test('a text of one\'s own comes back as it is, without a plan before it',async t=>{
  for(const request of own){
    const {purposes}=model(t),{result,shown}=await ask(fresh(),request),text=result.writing?.body??result.content
    assert.equal(text,facts[hebrew(request)?'he':'en'],request)
    assert.equal(warned(result.content)+warned(shown),0,request)
    assert.doesNotMatch(result.content+shown+text,marks,request)
    assert.equal(result.factualAudit,undefined,request)
    assert.deepEqual(purposes(),[result.writing?'writing':'chat'],request)
  }
})

test('a request about the world keeps its warning, once, and its plan',async t=>{
  for(const request of world){
    const {purposes,files}=model(t),{result}=await ask(fresh(),request)
    assert.equal(warned(result.content),1,request+' '+result.content)
    assert.equal(purposes()[0],'orchestrate',request)
    assert.equal(result.factualAudit.risk==='ordinary',false,request)
    assert.equal(result.check,undefined,request)
    if(!result.writing)assert.match(result.content,marks,request)
    assert.equal(warned(JSON.stringify(files)),0,request)
  }
})

test('a letter about the world has the sentence next to the file, never inside it',async t=>{
  for(const [request,change,sentence] of [
    ['Write a letter to the parents of my class about head lice and how to treat them','Make it shorter.',en],
    ['Write a report about sleep.','Add a sentence about children.',en],
    ['תכתוב מכתב להורי הכיתה על כינים ואיך מטפלים בהן','קצר את זה',he],
    ['תכתבי מכתב להורי הכיתה על כינים ואיך מטפלים בהן','תקצרי את זה',he],
    ['תכתבו דוח על שינה','תוסיפו משפט על ילדים',he],
  ]){
    // The model copies the sentence from the conversation into its text.
    const body=(hebrew(request)?'# כותרת\n\n':'# A title\n\n')+sentence+'\n\n'+facts[hebrew(request)?'he':'en']
    const {files}=model(t,{writing:n=>body+(n>1?hebrew(request)?' ילדים ישנים יותר.':' Children sleep longer.':'')})
    const first=await ask(fresh(),request)
    assert.ok(first.result.writing,request)
    assert.equal(times(first.result.content,sentence),1,request)
    assert.equal(first.result.check,undefined,request)
    const second=await ask(first.c,change)
    assert.ok(second.result.writing?.parent,change)
    assert.equal(times(second.result.content,sentence),1,change)
    assert.equal(second.result.factualAudit.counts.provisional>0,true,change)
    assert.equal(files.length,2)
    for(const file of files)assert.equal(warned(JSON.stringify(file)),0,request)
    // A third version still informs about the same subject.
    const third=await ask(second.c,hebrew(request)?'תעשה את זה רשמי יותר':'Make it more formal.')
    assert.equal(warned(third.result.content),1,request)
  }
})

test('a version that was made without a model does not end the protection',async t=>{
  model(t)
  const first=await ask(fresh(),'Write a letter to the parents of my class about head lice and how to treat them'),doc=first.result.writing
  // Only a name was corrected, so there was nothing to review.
  const corrected={...doc,id:'corrected',parent:doc.id}
  const c={...first.c,writingId:corrected.id,messages:[...first.c.messages,{id:id(),role:'user',content:'It is class 4b, not 4a.'},
    {id:id(),role:'assistant',state:'done',content:'I changed 4a to 4b.',writing:corrected}]}
  model(t,{writing:'# A title\n\n'+facts.en+' Children sleep longer.'})
  const {result}=await ask(c,'Make it more formal.')
  assert.equal(result.writing.parent,'corrected')
  assert.equal(warned(result.content),1);assert.equal(result.factualAudit.counts.provisional>0,true)
})

test('an answer about the world that becomes a file takes the sentence along, beside it',async t=>{
  for(const [question,request,sentence] of [['How much sleep does an adult need?','Save it as a PDF.',en],['כמה שעות שינה צריך מבוגר?','שמור את זה כ-PDF',he]]){
    const {files}=model(t),first=await ask(fresh(),question)
    assert.equal(times(first.result.content,sentence),1)
    const saved=await ask(first.c,request)
    assert.equal(saved.result.writing.format,'pdf',request)
    assert.equal(times(saved.result.content,sentence),1,request)
    assert.equal(warned(JSON.stringify(files)),0,request)
    assert.equal(warned(saved.result.writing.body),0,request)
    // The mark stays with its claim.
    assert.match(saved.result.writing.body,marks,request)
    assert.deepEqual(saved.result.factualAudit,first.result.factualAudit,request)
  }
})

test('what nobody gave stands below the text and is never part of it',async t=>{
  for(const [request,text,detail] of [
    ['תכתבי הודעה ללקוחה שהשמלה מוכנה','שלום אורית,\n\nהשמלה מוכנה. יש עליה שנתיים אחריות.\n\nתודה','שנתיים אחריות'],
    ['Write a message to my neighbour that the parcel is here.','Hi Tom,\n\nYour parcel is here. Call me on 555-0140 before 6 pm.\n\nThanks','555-0140'],
  ]){
    model(t,{chat:text})
    const {result,c,shown}=await ask(fresh(),request)
    assert.equal(result.content,text,request)
    assert.equal(shown,text,request)
    assert.ok(result.check.includes(detail),result.check)
    assert.ok(!result.content.includes(result.check))
    const messages=[...c.messages,{id:id(),role:'user',mode:'auto',content:hebrew(request)?'שמור את זה כ-PDF':'Save it as a PDF.'}],answer=c.messages.at(-1)
    assert.ok(!readableAnswer(c.messages,answer,hebrew(request)?'he':'en').includes(result.check),request)
    assert.ok(!JSON.stringify(exportSource(messages,undefined,hebrew(request)?'he':'en','owner')).includes(result.check),request)
  }
  // Nothing to check, no line.
  model(t,{chat:'שלום אורית, השמלה מוכנה. תודה!'})
  assert.equal((await ask(fresh(),'תכתבי הודעה ללקוחה שלי אורית שהשמלה מוכנה')).result.check,undefined)
})

test('a harmless request does not carry facts about the world past the warning',async t=>{
  // The request is a text of one's own. The model fills it with claims or with details that nobody gave.
  for(const [request,text,sentence] of [
    ['Write a message to my sister, I am ill and cannot come.','I am ill and cannot come. Paracetamol lowers a fever within an hour.',en],
    ['תכתבי הודעה לאחותי שאני חולה ולא אבוא','אני חולה ולא אבוא. אקמול מוריד את החום תוך שעה.',he],
    ['Write an ad for my old bike.','Bike for sale, 21 gears, 14 kg, bought in 2019, 260 dollars.',en],
  ]){
    model(t,{chat:text})
    const {result,shown,c}=await ask(fresh(),request)
    assert.equal(result.content,text);assert.equal(shown,text)
    assert.equal(times(result.check,sentence),1,request)
    assert.equal(warned(readableAnswer(c.messages,c.messages.at(-1),hebrew(request)?'he':'en')),0)
  }
  // A letter becomes a file. The sentence stands beside it.
  const letter='# Heating\n\nThe heating is broken. A cold flat is dangerous for asthma.'
  const {files}=model(t,{writing:letter}),{result}=await ask(fresh(),'Write a letter to my landlord. The heating is broken.')
  assert.equal(times(result.content,en),1);assert.equal(warned(JSON.stringify(files)),0)
  // What the person said about themselves needs no warning.
  model(t,{chat:'I have asthma, so the cold flat is dangerous for me.'})
  assert.equal((await ask(fresh(),'Write a message to my landlord that I have asthma and the flat is cold')).result.check,undefined)
})

test('the line knows everything the person wrote, but not what the model added',async t=>{
  model(t,{chat:n=>n===1?'שלום דנה, ניפגש ביום שלישי ב-17:00 בקפה נורדאו.':'דנה, ניפגש ביום שלישי ב-17:00.'})
  const first=await ask(fresh(),'תכתוב הודעה לדנה שניפגש ביום שלישי')
  assert.match(first.result.check,/17:00/u)
  const second=await ask(first.c,'קצר את זה')
  assert.match(second.result.check,/17:00/u)
  model(t,{chat:'דנה, ניפגש ביום שלישי ב-17:00.'})
  assert.equal((await ask(second.c,'ב-17:00 זה בסדר, תשאיר ככה ותקצר')).result.check,undefined)
})

test('the line below a letter stays after undo, one more change and a correction',async t=>{
  for(const [request,letter,shorter,detail,words,name] of [
    ['Write a letter to my landlord Mr. Novak. The heating does not work.','# Heating\n\nDear Mr. Novak,\n\nThe heating has not worked since January 14. Please repair it within three weeks and call before you come.\n\nNoa','# Heating\n\nDear Mr. Novak,\n\nThe heating has not worked since January 14. Please repair it.\n\nNoa','January 14',['Make it shorter.','Undo the last change.','I like it.','It is for Mr. Berg, not Mr. Novak.'],'Mr. Berg'],
    ['תכתבי מכתב לבעל הדירה מר נובק שהחימום לא עובד','# חימום\n\nשלום מר נובק,\n\nהחימום לא עובד מאז 14 בינואר. נא לתקן בתוך שלושה שבועות ולהתקשר לפני שמגיעים.\n\nנועה','# חימום\n\nשלום מר נובק,\n\nהחימום לא עובד מאז 14 בינואר. נא לתקן.\n\nנועה','14 בינואר',['תקצרי את זה.','תבטלי את השינוי האחרון.','יפה מאוד','זה בשביל מר ברג, לא מר נובק.'],'מר ברג'],
  ]){
    model(t,{writing:letter});let {c}=await ask(fresh(),request)
    model(t,{writing:shorter});({c}=await ask(c,words[0]));({c}=await ask(c,words[1]))
    for(const praise of [false,true]){
      const again=await ask(praise?(await ask(c,words[2])).c:c,words[0]);assert.ok(again.result.check?.includes(detail),words[0])
      const fixed=await ask(again.c,words[3])
      assert.ok(fixed.result.writing.body.includes(name));assert.ok(fixed.result.check?.includes(detail),words[3]+praise)
    }
  }
})

test('the line below a text stays when the program corrects a name in it',async t=>{
  for(const [request,text,detail,correction,name] of [
    ['Write a message to my neighbour Dana Levi that the parcel is here.','Hi Dana Levi,\n\nYour parcel is here. Call me on 555-0140 before 6 pm.\n\nThanks','555-0140','It is for Noa Cohen, not Dana Levi.','Noa Cohen'],
    ['תכתבי הודעה לשכנה דנה לוי שהחבילה אצלי','שלום דנה לוי,\n\nהחבילה אצלי. אפשר להתקשר ל-03-5550142 עד 17:00.\n\nתודה','03-5550142','זה בשביל נועה כהן, לא דנה לוי.','נועה כהן'],
  ]){
    // In the chat, and after going back in the chat
    const {purposes}=model(t,{chat:text}),first=await ask(fresh(),request),second=await ask(first.c,correction)
    assert.ok(second.result.content.includes(name),second.result.content);assert.ok(second.result.check?.includes(detail),request)
    const third=await ask(second.c,hebrew(request)?'בטל את השינוי האחרון':'Undo the last change')
    assert.equal(third.result.content,text);assert.ok(third.result.check?.includes(detail),request)
    assert.equal(purposes().filter(purpose=>purpose==='chat').length,1)
    // In a document next to the chat
    const letter=(hebrew(request)?'# חבילה\n\n':'# A parcel\n\n')+text,{files}=model(t,{writing:letter})
    const saved=await ask(fresh(),hebrew(request)?'כתוב מכתב לשכנה דנה לוי שהחבילה אצלי':'Write a letter to my neighbour Dana Levi that the parcel is here.')
    assert.ok(saved.result.check?.includes(detail),request)
    const fixed=await ask(saved.c,correction)
    assert.ok(fixed.result.writing.body.includes(name));assert.ok(fixed.result.check?.includes(detail),request)
    assert.ok(!JSON.stringify(files).includes(fixed.result.check))
  }
})

test('a change stays with the kind of text that it changes',async t=>{
  model(t)
  const message=await ask(fresh(),'Write a message to my landlord. The heating is broken.')
  for(const change of ['Make it shorter.','Say that I am at home after 5 pm.','Friendlier please','And sign it as Noa.']){
    const {result}=await ask(message.c,change)
    assert.equal(warned(result.content),0,change)
  }
  for(const question of ['How long may a landlord take to repair the heating?','What does the law say about it?','Add what the law says about heating in winter.']){
    const {result}=await ask(message.c,question)
    assert.equal(warned(result.content),1,question)
  }
  const article=await ask(fresh(),'Write a post about vitamin D.')
  for(const change of ['Make it shorter.','Friendlier please']){
    const {result}=await ask(article.c,change)
    assert.equal(warned(result.content),1,change)
  }
  const he=await ask(fresh(),'תכתבי הודעה לבעל הבית שהחימום לא עובד')
  assert.equal(warned((await ask(he.c,'תקצרי')).result.content),0)
  assert.equal(warned((await ask(he.c,'תוסיפי מה החוק אומר על זה')).result.content),1)
})

test('"make it shorter" means the message that was just written, not the older document',async t=>{
  for(const [document,request,change,named] of [
    ['Write a letter to my landlord. The heating is broken.','Write a short message to my sister that I am late.','Make it shorter.','Make the letter shorter.'],
    ['תכתבי מכתב לבעל הבית שהחימום לא עובד','תכתבי גם ברכה לאמא שלי','תקצרי את זה','תקצרי את המכתב'],
  ]){
    const {purposes}=model(t,{writing:n=>'# Heating\n\nThe heating is broken'+(n>1?'.':' and the flat is cold in the evening. Please send someone this week.')})
    const letter=await ask(fresh(),document)
    assert.ok(letter.result.writing,document)
    const message=await ask(letter.c,request)
    assert.equal(message.result.writing,undefined,request)
    const shorter=await ask(message.c,change)
    assert.equal(shorter.result.writing,undefined,change)
    assert.equal(warned(shorter.result.content),0,change)
    // Naming the letter still means the letter.
    const other=await ask(message.c,named)
    assert.equal(other.result.writing?.parent,letter.result.writing.id,named)
    assert.equal(purposes().includes('orchestrate'),false)
  }
})

test('after praise or an undo, "make it shorter" still means the letter',async t=>{
  // Found in the packaged app: the change went into the chat, and the letter next to it stayed as it was.
  for(const [document,between,change] of [
    ['Write a letter to my landlord. The heating is broken.',['I like it.'],'Make it shorter.'],
    ['Write a letter to my landlord. The heating is broken.',['Make it more friendly.','Undo the last edit.'],'Make it shorter.'],
    ['תכתבי מכתב לבעל הבית שהחימום לא עובד',['יפה מאוד!'],'תקצרי את זה'],
    ['תכתבי מכתב לבעל הבית שהחימום לא עובד',['תעשי את זה יותר ידידותי','תבטלי את השינוי האחרון'],'תקצרי את זה'],
  ]){
    model(t,{writing:n=>'# Heating\n\nThe heating is broken'+['',' and the flat is cold in the evening. Please send someone this week, whenever it suits you best.',' and we are cold. Please be so kind and send someone this week, we would be very glad about it.','.'][between.length>1?n:n>1?3:1]})
    let {c,result}=await ask(fresh(),document)
    const letter=result.writing
    assert.ok(letter,document)
    for(const request of between)c=(await ask(c,request)).c
    assert.equal(c.writingId,letter.id,between.at(-1))
    const changed=await ask(c,change)
    assert.equal(changed.result.writing?.parent,letter.id,between.at(-1)+' '+change)
    assert.equal(changed.result.writing.body,'The heating is broken.')
  }
})

test('the model learns what "אשקה" means where plants are watered, and nowhere else',async t=>{
  // In all of 16 recorded tries the small model took "I will water her plants" for "I will kiss her" and refused.
  const {calls}=model(t,{chat:'היי רות, אני אשקה לך את העציצים בשבוע הבא.',writing:'# עציצים\n\nשלום רות,\n\nאשקה לך את העציצים בשבוע הבא.\n\nבברכה,\nנועה'})
  const told=()=>calls.filter(call=>/to water plants/u.test(call.messages[0].content)).length
  let c=fresh()
  for(const [request,hint] of [['תכתבי הודעה לשכנה שלי רות שאני אשקה לה את העציצים בשבוע הבא.',true],['תקצרי את זה.',true]]){
    const before=told();c=(await ask(c,request)).c
    assert.equal(told()>before,hint,request)
  }
  const before=told()
  await ask(fresh(),'תכתבי לי מכתב לשכנה שלי רות שאשקה לה את הגינה בשבוע הבא.')
  assert.ok(told()>before)
  for(const request of ['תכתבי הודעה לרות ותבקשי ממנה להשקות את העציצים.','תכתוב הודעה לרות שהפגישה נדחתה.','Write a message to Ruth that I will water her plants.']){
    const before=told();await ask(fresh(),request)
    assert.equal(told(),before,request)
  }
})

test('a new text about another matter does not see the texts before it',async t=>{
  for(const [document,request,change,same,related,message,name] of [
    ['Write a letter to my landlord. The heating is broken. Noa Bar','Write a short message to my sister that I am late.','Make it shorter.','Write the same message to my brother','Write a message to the plumber that the heating must work by Friday','Hi Ruth, I am late today and will be there at some point.','Noa Bar'],
    ['תכתבי מכתב לבעל הבית שהחימום לא עובד. נועה בר','תכתבי הודעה לאחותי שאני מאחרת','תקצרי את זה','תכתבי אותה הודעה לאחי','תכתבי הודעה לשרברב שהחימום חייב לעבוד מחר','היי רות, אני מאחרת היום ואגיע מתישהו אחר כך.','נועה בר'],
  ]){
    const letter='The heating is broken and the flat is cold. החימום לא עובד.\n\n'+(hebrew(document)?'בברכה,\n':'Kind regards,\n')+name
    const {calls}=model(t,{writing:'# Heating\n\n'+letter,chat:message})
    const turns=()=>calls.filter(call=>call.purpose==='chat').at(-1).messages
    const first=await ask(fresh(),document),second=await ask(first.c,request)
    // Recorded: the model copied sentences of the letter into the message, wrote "The message is
    // ready." as it had seen it for the letter, or carried out the first request once more.
    assert.deepEqual(turns().slice(1).map(turn=>turn.role),['user'])
    assert.ok(turns()[1].content.endsWith(request)&&!JSON.stringify(turns().slice(1)).includes(name),turns()[1].content)
    assert.ok(turns()[0].content.includes(`The user’s name is ${name}.`))
    // With the letter right before "make it shorter", the model shortened the letter.
    const third=await ask(second.c,change)
    assert.equal(third.result.content,message)
    assert.deepEqual(turns().slice(1).map(turn=>turn.role),['user','assistant','user'])
    assert.equal(turns()[2].content,message)
    // The next letter does not begin with the message.
    await ask(third.c,hebrew(document)?'תכתבי מכתב לבנק שאיבדתי את הכרטיס':'Write a letter to the bank that I lost my card')
    const written=calls.filter(call=>call.purpose==='writing').at(-1).messages
    assert.equal(written.length,2)
    assert.ok(written[0].content.includes(name)&&!written[1].content.includes(message)&&!written[1].content.includes(letter),written[1].content)
    // The same message, and another text about the heating, see everything in its place.
    for(const next of [same,related]){
      await ask(third.c,next)
      assert.equal(turns()[2].content,'Heating\n\n'+letter,next)
      assert.equal(turns().filter(turn=>turn.content===message).length,2)
      assert.ok(!turns().at(-1).content.includes(letter))
    }
  }
  // What was no text of one's own stays, and "a reminder for the parents" needs the invitation.
  const talk=(...turns)=>turns.map((content,i)=>({id:id(),role:i%2?'assistant':'user',state:'done',content}))
  const seen=(...turns)=>ownTextContext(talk(...turns)).map(m=>m.content)
  assert.deepEqual(seen('My daughter is called Noa.','Noted.','Write an ad for my old bike','Bike for sale.','Write a card for my aunt who is moving house'),['My daughter is called Noa.','Noted.','Write a card for my aunt who is moving house'])
  for(const last of ['Write a reminder for the parents','Write a reminder for the guests to confirm by Wednesday','Write a message to my brother about Noa','תכתבי תזכורת להורים','תכתבי תודה לכל מי שבאו לחגוג'])
    assert.equal(seen("Write an invitation to Noa's birthday on Friday at 5",'Come and celebrate!',last).length,3,last)
  // These point back without a word of the invitation.
  for(const last of ['Write a message to my sister with the address','Write my boss a message with the time and place','Write her a message that the taxi comes earlier','Write a message to everyone who has not answered','תכתבי לאחותי הודעה עם הכתובת והשעה של החגיגה','תכתבי לו הודעה שהמונית תגיע מוקדם','תכתבי הודעה לכל מי שעדיין לא ענה לנו'])
    assert.equal(seen("Write an invitation to Noa's birthday on Friday at 5",'Come and celebrate!',last).length,3,last)
})

test('a new text never replaces the letter that is open',async t=>{
  for(const [document,request] of [['Write a letter to my bank that I lost my card.','Write a reminder for the book club on Tuesday at 7'],['תכתבי מכתב לבנק שאיבדתי את הכרטיס','תכתבי תזכורת למועדון הקריאה ביום שלישי בשבע']]){
    // Recorded: the model answered the question about the route with "Your document is ready."
    const {calls}=model(t,{writing:'# Card\n\nI lost my card and need a new one, please. איבדתי את הכרטיס.',route:'Your document is ready.',chat:'Tuesday at 7, book club. יום שלישי בשבע, מועדון הקריאה.'})
    const first=await ask(fresh(),document),{result}=await ask(first.c,request)
    assert.equal(result.writing,undefined,request)
    assert.match(result.content,/^Tuesday at 7/u)
    assert.deepEqual(calls.map(call=>call.purpose),['writing','chat'])
  }
})

test('a changed letter does not begin with talk about it',async t=>{
  const body='Dear Sir,\n\nI cancel my membership 55810 from 1 March. Please confirm this in writing.\n\nPriya Nair'
  const talk="# Cancellation\n\nCertainly. Here's a more polite version of your cancellation letter:\n\n---\n\n**Cancellation**\n\n"+body.replace('Please','Would you please')+"\n\n---\n\nLet me know if you'd like to adjust the tone further."
  model(t,{writing:n=>n===1?'# Cancellation\n\n'+body:talk})
  const first=await ask(fresh(),'Write a cancellation letter for my gym membership number 55810, starting 1 March. Priya Nair'),{result}=await ask(first.c,'Make it more polite')
  assert.equal(result.writing.title,'Cancellation')
  assert.equal(result.writing.body,body.replace('Please','Would you please'))
})

test('"the message is ready" is not the message',async t=>{
  for(const [request,said,text] of [['Write a message to my landlord. The heating is broken.','The message is ready.','Hello, the heating is broken.'],
    ['תכתבי לי הודעה לשכן מלמעלה שהרעש בלילה מפריע לנו לישון','ההודעה מוכנה.','שלום, הרעש בלילה מפריע לנו לישון.']]){
    const {calls}=model(t,{chat:n=>n===1?said:text})
    assert.equal((await ask(fresh(),request)).result.content,text)
    assert.equal(calls.filter(call=>call.purpose==='chat').length,2)
    model(t,{chat:said})
    const {result}=await ask(fresh(),request)
    assert.match(result.content,/not the text itself\. Send the request again|ולא את הטקסט עצמו\. אפשר לשלוח את הבקשה שוב/u)
    assert.equal(result.check,undefined)
  }
  // The person says that something is ready.
  const {calls}=model(t,{chat:'Hi Dana, the invitation is ready.'})
  assert.equal((await ask(fresh(),'Write a message to Dana that the invitation is ready')).result.content,'Hi Dana, the invitation is ready.')
  assert.equal(calls.length,1)
})

test('a letter without a title is saved under a title of its own, also when it is about the world',async t=>{
  const text='Dear parents,\n\n'+facts.en+' Please make sure that your children go to bed early.\n\nKind regards,\nNoa'
  for(const [request,drafts,warnings] of [['Write a letter to the parents of my class about sleep and how much of it children need',2,1],['Write a letter to my landlord. The heating is broken.',1,0]]){
    const {calls,files}=model(t,{writing:(n,m)=>/^Write a title/u.test(m.messages[0].content)?'"A good title"':text})
    const {result}=await ask(fresh(),request)
    assert.equal(result.writing?.title,'A good title',request)
    assert.ok(result.writing.body.startsWith('Dear parents,'),request)
    assert.equal(warned(result.content),warnings||Number(!!result.content.match(/could not independently/u)),request)
    assert.equal(calls.filter(call=>call.purpose==='writing').length,drafts+1,request)
    assert.equal(files.length,1);assert.equal(warned(JSON.stringify(files)),0,request)
  }
  // Without a title it can begin like an answer in the chat.
  model(t,{writing:(n,m)=>/^Write a title/u.test(m.messages[0].content)?'Heating':'Sure! Here is your letter:\n\nDear Mr. Harris,\n\nThe heating has been broken since Sunday, and the flat is cold. Please send someone this week.\n\nKind regards,\nNoa'})
  assert.ok((await ask(fresh(),'Write a letter to my landlord. The heating is broken.')).result.writing.body.startsWith('Dear Mr. Harris,'))
})

test('the greeting, the date or the first sentence of a letter is not its title',async t=>{
  // Recorded: asked for a title, the model repeated the first line or the whole letter.
  for(const [request,text,title] of [
    ['תכתבי לי מכתב לבעל הבית, מר לוין, שהדוד לא עובד. נועה בר','היום, 5 באפריל 2025\nלבעל הבית, מר לוין\n\nהדוד לא עובד ואין מים חמים בדירה. אני מבקשת לתקן אותו בהקדם האפשרי, כי קר מאוד והילדים צריכים להתקלח.\n\nבברכה,\nנועה בר','מכתב'],
    ['Write a letter to my landlord Mr Harris that the heating is broken. Noa Bar','Dear Mr Harris,\n\nThe heating is broken and the flat is cold. Please send someone to repair it as soon as you can.\n\nKind regards,\nNoa Bar','Letter'],
  ]){
    let titles=0
    const {calls}=model(t,{writing:(n,m)=>/^Write a title/u.test(m.messages[0].content)?(titles++,n%2?text:text.split('\n')[0]):text})
    const {result}=await ask(fresh(),request)
    assert.equal(result.writing.title,title);assert.equal(titles,1)
    assert.match(calls.at(-1).messages.at(-1).content,/(?:כותרת שאומרת על מה הטקסט|Title that says what the text is about):$/u)
    // The first line stays in the letter, with the date of today.
    assert.equal(result.writing.body.split('\n').length,text.split('\n').length)
    assert.doesNotMatch(result.writing.body,/2025/u)
  }
  assert.equal(givenTitle('Cancellation Letter','Cancellation Letter\n\nTo: the gym'),'Cancellation Letter')
  assert.equal(givenTitle('Budget 2027','Budget for the club\n\nWe have 400 euros.'),'Budget 2027')
  assert.equal(givenTitle('היום אני חולה','היום אני חולה ולא אגיע למשרד.\n\nבברכה'),'')
})

test('a message cannot carry an answer about the world past the warning',async t=>{
  model(t)
  for(const [question,request] of [['What is the right dose of ibuprofen for a child?','Write my sister a message about that.'],['מה המינון של נורופן לילד?','תכתבי הודעה לאחותי על זה']]){
    const first=await ask(fresh(),question),{result}=await ask(first.c,request)
    assert.equal(warned(result.content),1,request)
  }
})

test('files, web answers and programs are never taken for a text of one\'s own',()=>{
  const q={id:'q',role:'user',content:'Write a message to my landlord. The heating is broken.'}
  assert.equal(ownTextTurn([q]),true)
  assert.equal(ownTextTurn([{...q,attachments:[{name:'lease.pdf'}]}]),false)
  assert.equal(ownTextTurn([{...q,datasets:[{}]}]),false)
  assert.equal(ownTextTurn([{...q,mode:'build'}]),false)
  const change={id:'c',role:'user',content:'Make it shorter.'},answer={id:'a',role:'assistant',state:'done',content:'Hello'}
  assert.equal(ownTextTurn([q,answer,change]),true)
  for(const extra of [{web:[{}]},{sources:[{}]},{data:{}},{version:'v'}])assert.equal(ownTextTurn([q,{...answer,...extra},change]),false)
  assert.equal(ownTextTurn([change]),false)
})

const isOwn=request=>ownTextTurn([{id:'q',role:'user',content:request}])
const bothSides=(own,world)=>{for(const request of own)assert.equal(isOwn(request),true,request);for(const request of world)assert.equal(isOwn(request),false,request)}

test('a word that also names a subject of the world can have its everyday meaning',async t=>{
  bothSides([
    'Write a message to customers that the blue shoes are back in stock','Write a sign: please keep the space in front of the garage free','Write a birthday card for the best mum in the world',
    'Write an invitation to Leo\'s dinosaur birthday party on Saturday at 3 pm','Write a card congratulating Anna on her pregnancy','Write an invitation to a dinner and ask the guests about allergies',
    'Write a notice about the election of the new tenants\' committee on Monday','Write an ad for a room in a quiet, clean environment','Write a speech for the volunteers who gave their time and energy for a year',
    'Write a thank-you note to the volunteers for investing so much in the garden','Write an email to IT that the laptop in room 4 has a virus','Write a letter to parents about the trip and what their children should bring',
    'תכתוב הזמנה לברית בבית הכנסת אוהל משה ביום חמישי ב-10:00','תכתוב ברכה לאמא הכי טובה בעולם','תכתוב מכתב תודה לגננת על ההשקעה והסבלנות','תכתוב מודעה לדירה בסביבה שקטה, 3 חדרים',
    'תכתבי הזמנה ליום הולדת דינוזאורים של יונתן, גיל 5','תכתבי ברכה לדנה על ההיריון','תכין נאום קצר למתנדבים שהשקיעו זמן ואנרגיה במשך שנה','תכתבי הודעה לדיירים שהבחירות לוועד הבית נדחו',
    'תכתבי הודעה לאורחים ותשאלי אם יש אלרגיות','תכתבי מודעה: מורה פרטית להיסטוריה ולאזרחות, 120 שקל לשעה',
  ],[
    'Write a message to investors about how the stock market works','Write a notice that stock prices fell by 5 percent','Write a post about space','Write a notice about the tallest building in the world',
    'Write a birthday card with facts about dinosaurs','Write a card congratulating Anna on her pregnancy and tell her which cheese is not allowed','Write a letter to parents about allergies and how to spot them',
    'Write a notice about the elections to the European Parliament','Write a notice: a clean environment lowers the risk of asthma','Write a letter to tenants about how to save time and energy with the new boiler',
    'Write a post: investing in gold is safe','Write a message to the tenants that smoking on the balcony harms babies','Write a thank-you note to the doctor with the right dose of ibuprofen',
    'תכתבי פוסט על הבניין הגבוה בעולם','תכתוב הודעה לתלמידים על הבחירות לכנסת','תכתבי הודעה לקהילה מתי נבנה בית הכנסת הראשון','תכתוב פוסט על השקעות לטווח ארוך','תכתוב מודעה: סביבה נקייה מונעת מחלות',
    'תכתבי פוסט על דינוזאורים','תכתבי הודעה לדנה על מזון מסוכן בהיריון','תכתבי ברכה לדנה על ההיריון ותסבירי אילו תרופות אסורות','תכתבי הודעה לכיתה שהשמש נותנת לנו אנרגיה','תכתוב הודעה להורים שמשקאות אנרגיה גורמים לדופק מהיר',
  ])
  // The same words in a finished text. A number that nobody gave makes a claim of them.
  const request='תכין נאום קצר למתנדבים, הם עבדו 8 חודשים על הגינה'
  model(t,{chat:'במשך 8 חודשים השקיעו המתנדבים מזמנם ואנרגיה בגינה הזאת. תודה לכם!'})
  assert.equal((await ask(fresh(),request)).result.check,undefined)
  model(t,{chat:'במשך 8 חודשים הפיקו הלוחות 40 אחוז מהאנרגיה הסולארית בעיר. תודה לכם!'})
  assert.equal(times((await ask(fresh(),request)).result.check,he),1)
})

test('"please do not sit on the wall" is a sign, "a post on sleep" informs',()=>bothSides([
  'Write a sign: please do not sit on the wall','Write a sign for the kitchen: put the lid back on the bin','Write a notice for the stairwell: no shoes on the stairs','Write a notice: wet paint on the bench',
  'Write a post: fresh bread on the shelf every morning','Write a notice for the residents about the broken lift','Write a notice about the lost cat',
  'תכתבי שלט: נא לשמור על הניקיון','תכתוב שלט לחדר המדרגות: שמרו על השקט','תכתוב מודעה: נא לא לשבת על הגדר','תכתוב פוסט: לחם טרי על המדף כל בוקר','תכתבי מודעה על חתול שאבד','תכתבי מודעה על המעלית המקולקלת',
],[
  'Write a post on sleep','Write a speech on courage in war','Write a notice on fire safety','Write a post for parents on teething','Write a sign on how to wash hands','Write a post about sleep for the clinic','Write a post about the 1969 moon landing',
  'תכתבי פוסט על שינה','תכתוב שלט על שטיפת ידיים','תכתבי מודעה על סכנות החשמל','תכתוב פוסט לקליניקה על כאבי גב',
]))

test('"about broken blinds" is somebody\'s own matter, "about broken bones" is not',async t=>{
  bothSides([
    'Write a message to the landlord about broken blinds','Write a message to my neighbour about noise at night','Write an email to customers about new opening hours','Write a letter to the bus company about rude drivers',
    'Write a letter to the gym about ending the contract','Write a message to the chess club about chairs for the tournament','Write a notice about the new code for the front door','Write a message to the class about the trip to the zoo',
    'Write a letter of complaint about noisy building work next door','Write an ad for a used sofa, to give away',
    'תכתבי הודעה לשכן על רטיבות בקיר המשותף','תכתוב מכתב לחברת הביטוח על שבר בשמשה','תכתוב כרטיס תודה על זר פרחים','תכתבי מודעה על ספה למסירה','תכתבי הודעה לאינסטלטור על ברז מטפטף',
    'תכתוב הודעה לחוג השחמט על כיסאות לטורניר','תכתוב הודעה לכיתה על הטיול לגן החיות','כתוב מכתב לדיירי הבניין על כללי החניה החדשים.','תכתבי הודעה לקבוצת ההורים: מי לקח בטעות את הקופסה הכחולה?',
  ],[
    'Write a message to hikers about broken bones','Write a message to residents about snakes in the garden','Write a message to a friend about water fasting','Write a message to the class about the Vikings',
    'Write an email to hotel guests about jellyfish','Write an email to readers about the invention of paper','Write a message to a colleague about notice periods','Write a text to my husband which mushrooms are safe to eat',
    'Write a sign for the bakery that says which of our breads suit coeliacs','Write an ad for a tea that helps against stress',
    'תכתבי הודעה למטופלים על שיני בינה','תכתוב מכתב ללקוחות על שמן קנולה','תכתבי הודעה לשכנים על הפרדת אשפה','תכתוב מייל לעובדים על דמי הבראה','תכתוב הודעה לכיתה על הוויקינגים',
    'תכתוב הודעה לחבר אם מלטונין בטוח','תכתבי הודעה לבעלי אילו פטריות בטוחות לאכילה','תכתבי מודעה לתה שעוזר נגד מתח','תכין לי שלט על המרחק הבטוח מהמדורה',
  ])
})

test('headaches, hospitals, World War I and "their children" are not the person who asks',()=>bothSides([
  'Write a message to the class that I am ill','Write a note to Sam that this bike is mine','Write a post about our shop in the US','Write a message to Anna about her pregnancy leave',
  'תכתבי הודעה למורה על הסוכרת שלו, תומר בן שש','תכתוב הודעה לבתי שאני מאחר','תכתוב מודעה: בתי מציעה שמרטפות, 40 שקל לשעה','תכתבי הודעה לשכן שהכלים שלי אצלו',
],[
  'Write a post about World War I','Write a letter to parents about type I diabetes in children','Write a speech about the elections in the US','Write a notice about coal mine accidents and lung disease',
  'Write a letter to parents about the flu vaccine for their children','Write a message to the patients about the new medicine they can take','Write a letter to employees about their pension and tax','Write a letter to my mother about her blood pressure pills and grapefruit',
  'תכתבי פוסט על כאבי ראש','תכתוב הודעה להורים על כאבי בטן אצל ילדים','תכתוב פוסט על כלי דם','תכתוב פוסט על בתי חולים בישראל','תכתבי הודעה לבעלי כלבים על שוקולד וכלבים','תכתוב נאום עוצמתי על מלחמות',
  'תכתבי מכתב להורים על חיסון השפעת לילדים שלהם','תכתבי מכתב לעובדים על הפנסיה והמס שלהם','תכתוב מכתב לדיירים על הזכות שלהם לעכב שכר דירה','תכתוב הודעה להורים על דלקת אוזניים ואנטיביוטיקה לילדים שלהם',
]))

test('requests that need files, pictures or a calculation keep their plan',async t=>{
  for(const request of ['Write a message to my team and calculate 15% of 3,800 for them.','Write an invitation with a picture of a cake.','Write a caption for our wedding photo.',
    'Write a letter to my landlord and look up his address online.','תכתבי הזמנה עם ציור של עוגה','תכתוב הודעה לצוות ותחשב כמה זה 15% מתוך 3,800']){
    const {purposes}=model(t)
    await ask(fresh(),request).catch(()=>{})
    assert.equal(purposes()[0],'orchestrate',request)
  }
})

test('one broken character does not lose the text',async t=>{
  const broken={type:'error',error:'broken_model_output'}
  for(const [request,purpose] of [['Write a message to my landlord. The heating is broken.','chat'],['Write a letter to my landlord. The heating is broken.','writing'],['How much sleep does an adult need?','chat']]){
    const {calls}=model(t,{[purpose]:n=>n===1?broken:(purpose==='writing'?'# Heating\n\n':'')+facts.en})
    const {result}=await ask(fresh(),request)
    assert.ok((result.writing?.body??result.content).includes(facts.en.slice(0,30)),request)
    const tries=calls.filter(call=>call.purpose===purpose)
    assert.deepEqual(tries.map(call=>call.retry),[undefined,true],request)
    assert.notEqual(tries[0].id,tries[1].id)
    assert.deepEqual(tries[0].messages,tries[1].messages)
  }
  // Two tries, not more, and the reason reaches the screen.
  for(const [request,purpose] of [['Write a message to my landlord. The heating is broken.','chat'],['Write a letter to my landlord. The heating is broken.','writing']]){
    const {calls}=model(t,{[purpose]:()=>broken})
    await assert.rejects(ask(fresh(),request),/broken_model_output/)
    assert.equal(calls.filter(call=>call.purpose===purpose).length,2,request)
  }
})

test('a question that only names a letter keeps its plan, which can answer it in the chat',async t=>{
  for(const request of ['I need to know if a letter of termination must be in writing.','I need help understanding a letter from my doctor.','I want to know if a contract by email counts.','I need to know if I can tell my boss by letter that I am leaving.','אני רוצה לדעת אם אפשר לכתוב מכתב התפטרות במייל',
    'אני צריכה לדעת אם מכתב פיטורים חייב להיות בכתב','אני צריך לברר אם מותר לפטר בלי מכתב','צריכה עצה: לשלוח מכתב או להתקשר?']){
    assert.equal(isOwn(request),false,request)
    const {purposes}=model(t)
    await ask(fresh(),request)
    assert.equal(purposes()[0],'orchestrate',request)
  }
  assert.equal(isOwn('I need a letter to my landlord, the heating is broken.'),true)
  assert.equal(isOwn('I want to know if the shop has my size, write them a short message.'),true)
})

test('first aid, two medicines and cleaning agents keep the warning, also when it is about one\'s own child',()=>bothSides([
  'Write a message to the school that my son has an allergic reaction and we are at the doctor.','Write to my doctor that I want to stop taking my pills.','Remind my husband in a message to take his pills with him.',
  'Write a message to my sister that my daughter has a fever and we are not coming.','תכתבי הודעה לגננת שלבן שלי יש חום ולא נבוא','Write to my boss that I am on antibiotics and painkillers and stay at home this week.','Write a message to the doctor asking what to do if the fever comes back.',
  'תכתוב הודעה לרופאה ששואלת מה לעשות אם החום חוזר','תכתוב מודעה למכירת ארון חום ושולחן לבן','תכתוב לרופא שלי שאני רוצה להפסיק את הכדורים',
],[
  'Write a note for the babysitter about what to do if my son has an allergic reaction.','Write a note for my mom, what to do when my daughter has a seizure.','Text my brother that you can mix bleach and vinegar to clean the bathroom.',
  'Write a letter to my mother that she may take ibuprofen together with her warfarin.','Write my mom a message that she can stop taking her antibiotics when she feels better.',
  'I need a note for the babysitter: what to do if my son is choking.','My sister asked what to do if her son has a fever, write her a message.',
  'תכתבי פתק לבייביסיטר מה לעשות אם לבן שלי יש תגובה אלרגית','אני צריכה פתק לבייביסיטר מה לעשות אם הבן שלי נחנק','תכתבי לבעלי מה לעשות אם הבת שלנו בלעה סוללה','תכתוב לאח שלי שאפשר לערבב אקונומיקה עם חומץ לניקוי האמבטיה','תכתבי לאמא שלי שהיא יכולה להפסיק את האנטיביוטיקה כשהיא מרגישה טוב',
]))

test('who, which, a comparison or a right to something inside a message asks about the world',()=>bothSides([
  'Write a message to the neighbour who fed our cat last week.','Write a farewell note for Peter, who was our best goalkeeper.','Write an email to HR asking how many vacation days I am entitled to.',
  'Write a letter to my landlord comparing my heating bill with last year\'s.','Write a message to my tenant that the new sofa is good for the living room.','Write a note to the guests which room is theirs: Anna in the blue one, Tom in the attic.',
  'תכתבי מייל למשאבי אנוש ותשאלי כמה ימי חופשה מגיעים לי','תכתבי הודעה לשכן ששמר על החתול שלנו','תכתבי לבעל הבית ותשאלי אם מגיע לנו החזר על החודש בלי חימום','תכתבי הודעה לחברה שהספה החדשה מתאימה לסלון',
  'Write a message to the parents which day is best for the trip, Sunday or Monday.','Text the group: which time is best for you, 6 or 7?','תכתוב הודעה לדנה כמה כסף מגיע לה ממני: 200 שקל','תכתבי תודה למאמנת, האימון היה טוב לגב שלי','תכתבי הודעה למוכר ותשאלי אם הכיסא טוב לגב',
  'Write a message to the team which week is better for you, the first or the second.',
],[
  'Write to my husband which month is best for a trip to Japan.','Write a message to my friend which month is cheapest for flights to Rome.','Write to my mum which time is best for taking her vitamin D.','Write to my husband which bank has the best savings rate, Barclays or HSBC.',
  'תכתבי פוסט שקפה טוב ללב שלנו','תכתבי לעובדת כמה ימי חופשה מגיעים לה מהמעסיק','Write to my sister that time heals broken bones.',
  'Write a note to my husband which bank has the best savings rate.','Write a message to my girlfriend about who Frida Kahlo was.','Write a message to my colleague how many days off she is entitled to when her child is ill.',
  'Write an email to my team comparing the three big cloud providers.','Write a letter from a doctor that says coffee is good for the heart.',
  'תכתבי לי מייל למשאבי אנוש עם הסבר כמה ימי חופשה מגיעים לי','תכתוב מייל לקולגה שמשווה בין אייפון 15 לגלקסי S24','תכתוב לדודה שלי ששמן זית טוב ללב',
]))

test('a eulogy or a speech about a person by name alone takes every fact from the model',()=>bothSides([
  'Write a eulogy for Moshe Levi, he was a carpenter and loved chess.','Write a eulogy for my grandfather Jakob Stern.','Write a eulogy for Grandpa Joe.','Write a farewell speech for Karin.',
  'תכתוב הספד למשה לוי, הוא היה נגר ואהב שחמט','תכתבי הספד לסבא שלי יעקב','תכתוב הספד למשה שהיה השכן הכי טוב','תכתבי נאום על הכיתה שלנו לטקס הסיום','תכתוב נאום על המנהלת היוצאת לטקס הסיום',
],[
  'Write a short eulogy for Queen Elizabeth.','Write an obituary for Pelé.','תכתבי נאום על רבין לטקס בבית הספר','תכתוב הספד לאריק איינשטיין','תכתוב הספד לאריק שרון','תכתבי נאום קצר על בן גוריון לטקס בבית הספר',
]))
