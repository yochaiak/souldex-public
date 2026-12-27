import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkLine,checkText,datesAsGiven,gaps,needsMemoryNote,unasked} from '../src/chat/textCheck.ts'
import {asksOwnText,informs,worldClaims} from '../src/chat/ownText.ts'
import {finishedDocument,finishedText,onlyAnnounces,separateNote} from '../src/chat/finishedText.ts'
import {smallRepairs} from '../src/chat/smallRepairs.ts'
import {withoutFileNote,withoutOwnRemarks,withoutSavingSteps} from '../src/chat/writingFormat.ts'
import {reviewFactualAnswer,withoutNotes} from '../src/chat/factualReliability.ts'

// Friday
const now=new Date(2026,11,25,9)
const found=(text,given)=>unasked(text,given,now)
const ask=content=>[{role:'user',content}]

test('details that nobody gave are named as they stand in the text',()=>{
  for(const [text,given,expected] of [
    ['לשולחן יש שנתיים אחריות.','מודעה למכירת שולחן',['שנתיים אחריות']],
    ['יש עליה אחריות שנתיים.','הודעה ללקוחה שהשמלה מוכנה',['שנתיים']],
    ['אני מבקשת החזר בהתאם לתקנות הבנקים וההסדרות של החזרה.','מכתב לבנק, גנבו לי את הארנק',['בהתאם לתקנות הבנקים וההסדרות']],
    ['בגלל שה나סח חולה, השיעור מבוטל.','הודעת ביטול לשיעור פסנתר, אני חולה',['שה나סח']],
    ['אחזור אליך תוך 14 ימי עסקים.','תכתוב תשובה ללקוח',['14 ימי עסקים']],
    ['נבקש תשובה תוך שבוע.','מכתב לעירייה על בור',['תוך שבוע']],
    ['המחיר הוא 450 ש"ח.','מודעה למכירת אופניים ב-400 שקל',['450 ש"ח']],
    ['ניפגש ביום שלישי ב-17:00.','תכתוב לדנה שניפגש ביום שני',['יום שלישי','17:00']],
    ['היום, 5 באוגוסט 2024','מכתב לוועד הבית',['5 באוגוסט 2024']],
    ['ההזמנה ל-14 בינואר 2025.','הזמנה ל-14 בינואר',['14 בינואר 2025']],
    ['טלפון: 052-1234567','הודעה, הטלפון שלי 054-7654321',['052-1234567']],
    ['בברכה,\nרון כהן','מכתב, חתום רון',['רון כהן']],
    ['לפי חוק השכירות אתה חייב לתקן.','מכתב לבעל הבית שהדוד התקלקל',['לפי חוק השכירות']],
    ['Call me at 555-0140.','My number is 555-0142',['555-0140']],
    ['The light has been broken since 1 December.','broken since 2 December',['1 December']],
    ['It comes with a 2-year warranty and costs $80.','ad for my bike, $70',['$80']],
    ['Please reply within 14 days.','letter to the landlord',['14 days']],
    ['Dear Mr. Harris,','letter to my landlord',['Mr. Harris']],
    ['My son, Ethan, will miss school.','letter to the teacher of my son',['Ethan']],
    ['See you on Tuesday at 7 pm.','see you on Monday',['Tuesday','7 pm']],
    ['We waited for an hour and a half.','we waited an hour',['an hour and a half']],
    ['The fund gives £34k.','£94,000, of which £60,000 is a fund',['£34k']],
    ['Come on 23 January.','from 22 to 29 January',['23 January']],
    ['Studies show that sleep helps.','message to my boss that I am late',['Studies show that sleep helps']],
    ['אני גר בדירה מספר 3, תל אביב.','מכתב לבעל הדירה',['דירה מספר 3']],
    ['I live in apartment 3.','letter to my landlord',['apartment 3']],
  ]){
    const details=found(text,given)
    for(const detail of expected)assert.ok(details.some(x=>x.includes(detail)),text+' '+JSON.stringify(details))
  }
})

test('the same number with another unit of time is another period',()=>{
  const he='האוטובוס איחר בשעה ו-20 דקות. חוזה לשנה, 3 ילדים.'
  assert.deepEqual(unasked('האוטובוס איחר ב-60 דקות ו-20 שניות.',he,now),['60 דקות','20 שניות'])
  // Half of what was given is something else.
  assert.deepEqual(unasked('האוטובוס איחר ב-20 דקות מהזמן המתוכנן.',he,now),['20 דקות'])
  assert.deepEqual(unasked('The bus was 20 minutes late.','The bus was an hour and 20 minutes late',now),['20 minutes late'])
  assert.deepEqual(unasked('The bus was 80 minutes late, an hour and twenty minutes.','The bus was an hour and 20 minutes late',now),[])
  assert.deepEqual(unasked('האוטובוס איחר ב-80 דקות, כלומר שעה ו-20 דקות. החוזה הוא ל-12 חודשים.',he,now),[])
  assert.deepEqual(unasked('The bus was 10 minutes late.','The bus was 20 minutes late',now),['10 minutes late'])
  assert.deepEqual(unasked('It lasts 24 months and 20 days.','A contract for two years, 20 minutes away',now),['20 days'])
  // Without a unit in the request the number can stand for anything.
  assert.deepEqual(unasked('We wait 20 minutes.','Say that we wait 20',now),[])
})

test('a month alone, a range and a sender that nobody gave are named',()=>{
  const he='מכתב לעירייה על בור בכביש ליד הבית שלי. כבר שני רוכבי אופניים נפלו שם. אמיר'
  assert.deepEqual(unasked('אחד נפל במרץ, והשני בפברואר. הבור בעומק 30–40 ס"מ.\n\nבברכה,\nאמיר',he,now),['במרץ','בפברואר','30-40 ס"מ'])
  assert.deepEqual(unasked('The first fell in March and the work takes 3-5 business days.','Write to the council that two cyclists fell',now),['in March','3-5 business days'])
  assert.deepEqual(unasked('הבור נמצא בין רחוב הזית לרחוב עמק, ושתלו שם 6ת עצים.','מכתב לעירייה על בור ברחוב הזית 9, שתלו שם 60 עצים',now),['רחוב עמק','6ת'])
  assert.deepEqual(unasked('הבור נמצא ברחוב שלום עליכם.','מכתב לעירייה על בור ברחוב הזית',now),['רחוב שלום'])
  assert.deepEqual(unasked('The hole is on Mill Road near Fern Road.','Write to the council about the hole on Fern Road',now),['Mill Road'])
  assert.deepEqual(unasked('הרחוב הזה הוא רחוב שקט, רחוב ללא מוצא. דירה 4ב.','מכתב לעירייה על הרחוב שלי, אני גר בדירה 4ב',now),[])
  assert.deepEqual(unasked('This is The Road we use, the main road. Our Street is quiet.','Write to the council about the hole',now),[])
  // The month of the day on which it is written, a month that was given, and words that only look like a month.
  assert.deepEqual(unasked('נפגשנו בדצמבר, ובמאי של הסרט פגשנו אחר כך. החוזה נגמר בינואר.','תכתוב לו שהחוזה נגמר ב-31 בינואר',now),[])
  assert.deepEqual(unasked('It may march on. We meet in January, for 3-5 days.','We meet on 4 January, for 3-5 days',now),[])
  assert.deepEqual(unasked('מזל טוב!\nבאהבה, המון אושר\nמיכל, בת דודה של יעל.','תכתוב ברכה לחתונה של בת דודה שלי יעל עם עומר',now),['מיכל'])
  assert.deepEqual(unasked('מזל טוב!\nיעל, בת דודה של עומר.','תכתוב ברכה לחתונה של בת דודה שלי יעל עם עומר',now),[])
})

test('a made-up code is named, and a letter without a name is not finished',()=>{
  assert.deepEqual(unasked('Please use the code SORRY10 for 10% off.','Apologize and offer 10% off',now),['SORRY10'])
  assert.deepEqual(unasked('הנה קוד WELCOME להזמנה הבאה.','תכתוב הודעת התנצלות ללקוחה',now),['WELCOME'])
  assert.deepEqual(unasked('Use SAVE20 or the code WELCOME. COVID-19 rules, 10AM-11AM, IBAN and PDF.','Offer SAVE20 or the code Welcome, from 10 to 11, COVID-19 rules',now),[])
  assert.equal(checkText('Dear Uncle Frank,\n\nGet well soon!\n\nBest,',ask('Write a get well card for my uncle Frank'),[],now),'Still to fill in: your name.')
  assert.equal(checkText('שלום רב,\nהדלת נעולה.\n\nבברכה,',ask('תכתוב מכתב לוועד הבית שהדלת נעולה'),[],now),'נשאר להשלים: השם שלך.')
  for(const [text,asked] of [['Hi Rob, the boiler service is on Thursday.\nThanks!','Tell Rob the boiler service is on Thursday'],['הדלת נעולה.\nתודה,','תכתוב הודעה שהדלת נעולה'],
    ['Get well soon!\n\nBest,\nRob','Write a card, Rob'],['Dear Frank,\n\nGet well soon!\nWith love.','Write a card for Frank']])assert.equal(checkText(text,ask(asked),[],now),undefined,text)
  // One gap is enough, the name in brackets is not named twice.
  assert.equal(checkText('Get well soon!\n[Your Name]\n\nBest,',ask('Write a card'),[],now),'Still to fill in: [Your Name].')
})

test('nothing is named that the person gave, in whatever form',()=>{
  for(const [text,given] of [
    ['ניפגש ביום שלישי בשעה 19:00.','ניפגש ביום שלישי ב-7 בערב'],
    ['התקלה נמשכת כבר שבועיים.','לא עובד כבר 14 יום'],
    ['אחרי שלוש שנים בחברה','עבדתי שם 3 שנים'],
    ['Dear Banking Team,\n\nI lost my card.','letter to my bank'],
    ['Hey Bro, I am late.','a text to my brother'],
    ['כבר שבועיים שהפנסים ברחוב אינם פועלים, ואין תאורה ברחוב שלנו.','מכתב לעירייה שהפנסים ברחוב הגפן לא עובדים כבר שבועיים'],
    ['It may get loud.\n\nKind regards,\nThe Hosts','a message to the neighbours that it may get loud'],
    ['My daughter Friday evening, my son on Saturday.','Friday my daughter, Saturday my son'],
    ['המפגש ביום שישי, 25 בדצמבר','תזמין אותם להיום'],
    ['נשמח לראותך מחר, 26 בדצמבר 2026.','תזמין אותם למחר'],
    ['ב-14 בינואר 2027 בשעה 20:00','ב-14 בינואר ב-20:00'],
    ['ביום חמישי, 14.1','ב-14 בינואר'],
    ['מחכים לך עד יום חמישי, 14.1.','עד יום חמישי, 14 בינואר'],
    ['We are away from Jan 22 to Jan 29.','from 22 to 29 January'],
    ['ייעדר מ-10 בפברואר עד 17 בפברואר','מ-10 עד 17 בפברואר'],
    ['החיובים החודשיים, 239 ש"ח בחודש. שני תשלומים חודשיים.','לחייב ב-239 שקל כל חודש, שני תשלומים'],
    ['A national fund gives £60k.','£60,000 from a national fund'],
    ['העלות היא 94 אלף שקל','94,000 שקל'],
    ['החזר של 570 ש"ח','החזר של 15% מתוך 3,800 שקל'],
    ['ברוכים הבאים ליום המיוחד הזה.','נאום לפתיחת הגינה'],
    ['לסדר לסעודות בשבת','ברכה לחתונה'],
    ['המחיר 2,350 ש"ח','שילמתי 2350 שקל'],
    ['טלפון 054-765-4321','הטלפון 0547654321'],
    ['לכבוד גב\' שמעוני,\n\nבברכה,\nנועה','בעלת הבית רות שמעוני. נועה'],
    ['Dear Mr. Okafor,\n\nBest regards,\nTom Whitaker','coach Okafor, from Tom Whitaker'],
    ['It starts at half past six on 3 March.','18:30, 3 March'],
    ['We waited for an hour and a half.','we waited 90 minutes'],
    ['הילד בן שנתיים וחצי','יובל בן שנתיים וחצי'],
    ['אחרי שלוש שנים וחצי','גרנו שם 3.5 שנים'],
    ['Seventeen years with us','after 17 years'],
    ['1. Milk\n2. Bread\n3. Eggs','shopping list'],
    ['שני קילו עגבניות, 3 מלפפונים, 1 קילו גבינה','רשימת קניות לשבת'],
    ['אחד הדברים שאני הכי אוהב בך','ברכה לאמא'],
    ['One day we will laugh about this.','message to my friend'],
    ['בברכה,\nמשפחה גולדין','מכתב המלצה לנגר. משפחת גולדין'],
    ['בברכה,\nהמשפחה של גולדין','מכתב המלצה לנגר. משפחת גולדין'],
    ['היום, יום שישי, 25 בדצמבר 2026, אנו פותחים את הגינה.','נאום לפתיחה של הגינה'],
    ['Two people who belong together.','A wedding card for Yael and Omer'],
    ['The part is 5 µm thick, that’s it.','Message to Dan that the part is 5 µm thick'],
    ['Уважаемый сосед, лифт не работает.','Write a note in Russian to my neighbour: the lift is broken'],
  ])assert.deepEqual(found(text,given),[],text)
})

test('what follows from the dates, a section number or an everyday word is not a detail',()=>{
  // From 4 to 7 December are three nights and four days.
  assert.deepEqual(found('We paid £486 for a three-night stay.','We stayed from 4 to 7 December and paid £486'),[])
  assert.deepEqual(found('We were there for a five-night stay.','We stayed from 4 to 7 December'),['five-night stay'])
  assert.deepEqual(found('הגן סגור 4 ימים.','הגן סגור מ-3 עד 6 בינואר'),[])
  assert.deepEqual(found('## 1. חודש לפני\n### 1.1. חיפוש דירה\n### 1.2. מסמכים','תכין רשימה למעבר דירה, חודש מראש'),[])
  assert.deepEqual(found('הדירה בשטח 2.5 דונם.','תכתוב מודעה למכירת הדירה'),['2.5'])
  // The first day of work, and the great interest.
  assert.deepEqual(found('אשמח לתרום כבר מהיום הראשון. אני מביעה את העניין הרב במשרה.','מכתב למשרה'),[])
  assert.deepEqual(found('בכבוד רב,\nהרב לוי','תכתוב מכתב לקהילה'),['הרב לוי'])
  assert.deepEqual(found('בנוכחות משפחת וקרובי הכלה, ובבית משפחת כהן','תכתבי הזמנה'),['משפחת כהן'])
  assert.deepEqual(found('ועד 22 בנובמבר 20[שנה]','עבדתי עד 22 בנובמבר'),[])
  // Half a word in another language, but not a name with a Hebrew prefix.
  assert.deepEqual(found('ניפגש בפארק הפסגה רעındaki, אשרו בWhatsApp או ב-SMS לכתובת tal@דואר.co.il','הזמנה לפארק הפסגה'),['רעındaki'])
  assert.deepEqual(found('היום אני חולה וwon לא להגיע, הקובץ בpdf והקישור לiPhone בzoom','הודעה לבוס שאני חולה'),['וwon'])
  // The number of the order was cut in two.
  assert.deepEqual(found('הזמנה מספר 604-17','הזמנה מספר 60417'),['604-17'])
  assert.deepEqual(found('בין 10-12 אנשים','יבואו 10 או 12 אנשים'),[])
  assert.deepEqual(found('דירה 3 חדרים, אני גר בדירה מספר 5.','מכתב לשכן, אני גר בדירה 5'),[])
})

test('a statement about health or the law is one, also with a word that ends like "I did"',()=>{
  const claims=[
    // "Medicinal", "significant", "nutritional" and "and when" look like the first person in Hebrew.
    'מומלץ טיפול תרופתי בלחץ דם גבוה.','אסור לשלב אספירין עם תוסף תזונתי.','שתייה מרובה מורידה באופן משמעותי את הסיכון לאבנים בכליות.','חשוב לדעת אם ומתי אסור לקחת אנטיביוטיקה.',
    'דבש אסור לתינוקות.','השוכר חייב לקבל הודעה של 90 יום.','Red wine is good for the heart.','Honey is dangerous for babies.','You must not drive after two beers.','The supplement strengthens the immune system.','This tea is safe and healthy and lowers blood pressure.',
  ]
  for(const text of claims){
    assert.equal(informs(text,'').length,1,text)
    const letter=/[א-ת]/u.test(text)?'שלום דנה,\n'+text+'\nנתראה, יואב':'Hi Dana,\n'+text+'\nSee you, Yoav'
    assert.equal(needsMemoryNote(letter,ask('Write a message to Dana'),[],now),true,text)
  }
  const own=[
    // The person speaks about themselves, asks for something or wishes something.
    'קיבלתי ממך טיפול משמעותי ואני מודה לך.','מצבי הבריאותי לא מאפשר לי לעלות במדרגות.','הבן שלי חולה בשפעת ולא יגיע מחר.','מזל טוב להולדת התינוק, שיהיה בריא!','הגינה סגורה, אסור להיכנס עם כלבים.','נשמח אם תוכלו לעשן באזורי עישון מותרים.',
    'I am on antibiotics until Friday.','Congratulations on the baby, may she be healthy and happy!','The broken step is dangerous, please fix it this week.','Thank you for looking after the cats.','Tenants must keep the hallway clear.',
  ]
  own.push('אסור לעשן בחלל המדרגות.','The storage space is dangerous while the lamp is broken.','הרעש הוא בעיקר בין 23:00 ל-00:30, ומשתנה בהתאם לסביבה.','Mould on the wall makes it difficult to keep a safe and comfortable living environment.',
    'This has made the flat uncomfortable and difficult to maintain a safe and healthy temperature.','חימום תקין הוא תנאי הכרחי לתנאי מגורים בטוחים ובריאים.')
  for(const text of own)assert.deepEqual([informs(text,''),worldClaims(text,'')],[[],[]],text)
  // A birthday card that speaks about the whole history of a man of 70. The number is the user's own.
  assert.deepEqual(informs('בגיל 70 אתה מושך איתך את ההיסטוריה של כולנו.','ברכה ליום הולדת 70 של אבא שלי'),[])
  assert.equal(informs('ההיסטוריה של העיר מתחילה בשנת 1909.','ברכה ליום הולדת 70 של אבא שלי').length,1)
  assert.equal(informs('הקרינה בחלל מסוכנת לאסטרונאוטים.','').length,1)
  assert.equal(informs('פלסטיק מזיק לסביבה ומתפרק אחרי 450 שנה.','').length,1)
})

test('a subject that is only part of a name does not make a text one about the world',()=>{
  const own=[
    'Write an ad for a parking space to rent','Write an ad for our new office space','Write a thank-you note to the medical team at the hospital','Write a message to the history teacher that Tom is ill',
    'Write an invitation to the health fair at the school','Write a get-well card for a colleague with the flu','Write a note to the neighbours about the recycling bins being full','Write a message to the tax adviser that the documents are ready',
    'Write an ad for a used electric car, 2021, 40,000 km','Write an invitation to a lecture on black holes on 4 March at 19:00','Write a card for the president of the chess club','Write a sign: no smoking on the balcony',
    'תכתבי לי מודעה להשכרת חלל מסחרי ברחוב הרצל','תכין שלט: אין לעשן בחלל המדרגות','תכתוב שלט: אסור לעשן בחלל המדרגות','Write a notice that nobody may park in the shared space','תכתבי הודעה למורה להיסטוריה שנועם חולה','תכתבי תודה לצוות הרפואי במחלקה','תכתבי פתק לשכנים שפחי המיחזור מלאים',
    'תכתוב הודעה ליועץ המס שהמסמכים מוכנים','תכתבי כרטיס החלמה לקולגה עם שפעת','תכתבי הזמנה להרצאה על חורים שחורים ב-4 במרץ ב-19:00','תכתבי מודעה: שיעורים פרטיים בהיסטוריה, 120 שקל לשעה','תכתוב כרטיס ברכה לרופאה שיוצאת לפנסיה',
  ]
  for(const request of own)assert.equal(asksOwnText(request),true,request)
  // The same names, but the text would state facts. Every word counts again.
  const world=[
    'Write a message for the pregnancy class: which foods are dangerous','Write a notice from the tax adviser about who has to file a return','Write a note to a colleague with the flu how long he is contagious','Write a message to a friend with diabetes about what she should eat',
    'Message to a friend with the medicines that must not be mixed with alcohol','Write a notice for the health centre about measles and who is at risk','Write an invitation to a talk about vitamins: vitamin D prevents colds','Write a post for World Health Day',
    'Write a sign for the science fair on how vaccines work','Write a speech for the history museum about the French Revolution','Write a notice for the first aid course: never move an injured person','Write a message to customers about the new tax rate','Write a post about space',
    'תכתבי מייל ללקוחות על שיעור המס החדש','תכתבי הודעה לעובדים על שיעור ההתחסנות בישראל','תכתבי הודעה לחברה עם תרופות שאסור לערבב עם אלכוהול','תכתבי פתק לקולגה עם שפעת כמה זמן הוא מידבק','תכתוב הודעה מיועץ המס מי חייב להגיש דוח',
    'תכתבו פוסט ליום המיחזור','תכין שלט ליריד המדע איך חיסון עובד','תכתבי הודעה לקבוצת ההיריון שדג נא מסוכן','תכתבי עלון למרכז המיחזור שמסביר איזה פלסטיק מתקבל','תכתבי הסבר על מסע בחלל',
  ]
  for(const request of world)assert.equal(asksOwnText(request),false,request)
})

test('the line is one line in the language of the request, and there is none without a reason',()=>{
  assert.equal(checkText('לשולחן יש שנתיים אחריות.',ask('מודעה למכירת שולחן'),[],now),'כדאי לבדוק: שנתיים אחריות. זה לא הופיע בבקשה שלך.')
  assert.equal(checkText('Come on Tuesday at 7 pm.',ask('Write an invitation'),[],now),'Worth checking: Tuesday, 7 pm. These were not in your request.')
  assert.equal(checkText('Dear all,\n\nThe water is off tomorrow.\n\n[Your Name]',ask('Notice: the water is off tomorrow'),[],now),'Still to fill in: [Your Name].')
  assert.equal(checkText('שלום [שם השכן], המפתח אצלי עד 17:00.',ask('הודעה לשכן שהמפתח אצלי'),[],now),'נשאר להשלים: [שם השכן]. כדאי לבדוק: \u206817:00\u2069. זה לא הופיע בבקשה שלך.')
  assert.equal(checkText('שלום, המפתח אצלי.',ask('הודעה לשכן שהמפתח אצלי'),[],now),undefined)
  // What the app remembers about the person was given by them too.
  assert.equal(checkText('בברכה,\nנועה לוי',ask('מכתב לשכן'),['קוראים לי נועה לוי'],now),undefined)
  assert.equal(checkLine(['a','b','c','d','e','f'],'en'),'Worth checking: a, b, c, d and 2 more. These were not in your request.')
  assert.equal(checkLine(['א','ב','ג','ד','ה','ו'],'he').includes('א, ב, ג, ד ועוד 2'),true)
  assert.equal(checkLine(['א','ב','ג','ד','ה'],'he').includes('א, ב, ג, ד, ה'),true)
  assert.equal(checkLine(['Studies show that sleep …'],'en'),'Worth checking: Studies show that sleep … This was not in your request.')
  assert.equal(checkText('a\nb',ask('x'),[],now)?.includes('\n')??false,false)
  assert.deepEqual(gaps('Dear [Name], see [the site](https://a.example) and [x] [ ]','Dear [Name]'),[])
})

test('talk around a text is removed, the text itself is not',()=>{
  const letter='Dear Mr. Harris,\n\nThe heating is broken. Please let me know if you can come on Friday.\n\nKind regards,\nNoa'
  for(const draft of [letter,'Sure! Here is your letter:\n\n'+letter,'Here’s the message you can send:\n\n---\n\n'+letter+'\n\n---\n\nLet me know if you’d like a more formal version.',
    'I’d be happy to help. Here’s the message:\n\n'+letter,'```\n'+letter+'\n```'])assert.equal(finishedText(draft),letter,draft)
  const he='שלום אורית,\n\nהשמלה מוכנה. אשמח אם תוכלי לבוא מחר.\n\nתודה'
  for(const draft of [he,'כמובן, הנה ההודעה:\n\n'+he,'בוודאי. הנה גרסה ידידותית וברורה יותר:\n\n'+he,'אשמח לעזור. הנה ההודעה שכתבת:\n\n'+he,'תודה על הבקשה. הנה ההודעה שכתבתי, מנקודת המבט שלך:\n\n'+he,'בוודאי!\n\n'+he,'ההודעה המוקszת:\n\n'+he,'הצגת הודעה לאורית:\n\n'+he,'הנה הנוסח המעודכן:\n\n---\n\n'+he+'\n\n---\n\nאם תרצי, אוכל להתאים את הסגנון.','"'+he+'"'])assert.equal(finishedText(draft),he,draft)
  for(const text of ['Here is to twenty happy years! We love you both.','זהו יום מיוחד עבורנו.\n\nמזל טוב!','בוודאי תשמחו לשמוע שהחימום תוקן.\n\nבברכה, נועה','אשמח לעזור. הנה הזמנים שלי:\n\n- ראשון\n- שני','תודה על הבקשה. נחזור אליך מחר.\n\nנועה','שלום לכולם, להלן הודעה מוועד הבית:\n\nהמים ינותקו מחר.',"I'd be happy to help.\n\nNoa",'Would you like to come to our party on Sunday? Let me know!','Let me know if you can come.','הנה אנחנו כאן, אחרי 32 שנה: משפחה אחת.\n\nתודה לך.'])
    assert.equal(finishedText(text),text)
  // An app sentence about a text that broke off belongs into the line.
  const cut=separateNote(he+'\n\nהתשובה הגיעה למגבלת האורך.')
  assert.deepEqual(cut,{text:he,note:'התשובה הגיעה למגבלת האורך.'})
  // Whatever is removed, a text remains.
  assert.ok(finishedText('Here is your message:').length>5)
})

test('a remark of the model about the saved file does not stay below the letter',()=>{
  const letter='# Heating\n\nDear Mr. Novak,\n\nthe heating has not worked since Monday.\n\nKind regards,\nNoa Levi'
  const finished=(text,change)=>finishedDocument(withoutFileNote(text,change))
  // All of these stood in Word files that the small model wrote.
  for(const remark of ['*Note: This letter has been written and is ready to be saved as a Word document.*','*Note: This letter is intended to be saved as a PDF for official record and delivery.*',
    '*Note: This letter is intended for delivery to Mr. Novak and should be saved as a Word document for official records.*',
    '*Note: This letter is intended for official communication and should be delivered via email or mail as appropriate.*','This document has been saved as a Word file.','*המסמך נשמר כמסמך Word.*','*המסמך זה מוכן להצגה כ-PDF. אפשר לשלוח אותו.*','הערה: המכתב מוכן לשמירה כקובץ Word.']){
    for(const between of ['\n\n','\n\n---\n\n'])assert.equal(finished(letter+between+remark),letter,remark)
    // A change that also says how to save the letter is not about the file.
    for(const change of ['Shorten it and save it as a Word document.','Add that the price is 200 and save it as a PDF.','תקצרי את המסמך.','תוסיפי שהמחיר 200 ותשמרי כ-PDF.'])
      assert.equal(finished(letter+'\n\n'+remark,change),letter,change)
    for(const change of ['Add a note that the letter is also saved as a Word file.','תוסיפי משפט שהמכתב נשמר גם כקובץ Word.'])
      assert.equal(finished(letter+'\n\n'+remark,change),letter+'\n\n'+remark,change)
  }
  // The last line of a letter can speak about the letter too.
  for(const last of ['This letter was sent by email and by registered mail.','This offer is valid until 31 January.','This document is valid without a signature.','המכתב נשלח גם בדואר רשום.','ההצעה בתוקף עד 31 בינואר.','המסמכים מצורפים כקובץ PDF.','Attached: the contract as a PDF.',
    'Note: This invitation is intended for adults only.','Note: This document is intended for internal use only.','Note: The document is ready for collection at our office.','הערה: ההזמנה מיועדת למבוגרים בלבד.','לתשומת לבכם: המסמך מוכן לאיסוף במשרד.'])
    assert.equal(finished(letter+'\n\n'+last),letter+'\n\n'+last,last)
})

test('invented dates belong into the line, a text full of figures keeps the sentence',()=>{
  // Four invented details in a letter about a broken heating had brought the sentence about unverified facts.
  const letter=ask('תכתבי לי מכתב לבעל הדירה, מר נובק. החימום לא עובד מיום שני.')
  for(const text of ['שלום מר נובק,\nהחימום לא עובד. אבקש תשובה עד יום שלישי, 29 באוגוסט 2024, בשעה 10:00 או 16:00. שדרה 12, תל אביב.\nבברכה, נועה',
    'Dear Mr. Novak,\nI was at home on Tuesday, August 27, at 9:00, at 14:00 and at 18:30. Call 02-555-0123.\nNoa']){
    assert.equal(needsMemoryNote(text,letter,[],now),false,text)
    assert.ok(unasked(text,letter[0].content,now).length>=4,text)
  }
  for(const text of ['The river is 6,650 km long, the next one 6,400 km and the third 6,300 km.','You pay 20% up to £50,270 and 40% up to £125,140.','לפי חוק העבודה מגיעים 12 ימים בשנה הראשונה ו-20 ימים בהמשך.'])
    assert.equal(needsMemoryNote(text,ask('Write a message to Dana'),[],now),true,text)
})

test('an end letter inside a word is repaired only where one reading is possible',()=>{
  for(const [damaged,right] of [['נשמח להיות עםכם','נשמח להיות עמכם'],['אני עםך','אני עמך'],['הצילוםו יפה','הצילומו יפה'],['לסיוםן','לסיומן'],['ענייןי','ענייני'],['תאםו','תאמו'],['ועדכוןי','ועדכוני'],
    ['שלוםרב,','שלום רב,'],['עםהילדים','עם הילדים'],['שלום, **עםכם** תמיד','שלום, **עמכם** תמיד']])
    assert.equal(smallRepairs(damaged,ask('תכתוב')),right)
  for(const text of ['שלום רב','אםכן','מנכ"ל','צה"ל','ד"ר כץ','רח\' הגפן','ףףף','אםאבא','https://he.example/עםכם','`עםכם`','```\nעםכם\n```','דןגולן'])
    assert.equal(smallRepairs(text,ask('תכתוב')),text,text)
  // What the person wrote stays as it is, a name for example.
  assert.equal(smallRepairs('בברכה, סםי','הודעה, סםי'.split(',').map(content=>({role:'user',content}))),'בברכה, סםי')
})

test('a year that the model added to a date of the person is taken away again',()=>{
  for(const [asked,written,right] of [
    ['מכתב התפטרות, היום האחרון שלי 31 בינואר','היום האחרון שלי: 31 בינואר 2025.','היום האחרון שלי: 31 בינואר.'],
    ['הזמנה ליום חמישי 14.1 ב-20:00','ביום חמישי, 14.1.2026, בשעה 20:00','ביום חמישי, 14.1, בשעה 20:00'],
    ['Resignation letter, my last day is 29 January','My last day will be **January 29, 2025**.','My last day will be **January 29**.'],
    ['An invitation for the 6th of February','Saturday, 6 February 2024, 4 pm','Saturday, 6 February, 4 pm'],
    ['Cancel my lesson today','No lesson today, 25 December 2024.','No lesson today, 25 December.'],
  ])assert.equal(datesAsGiven(written,ask(asked),'',now),right)
  // The right year, a year of the person, a date of the model and a version that the person edited stay.
  for(const [asked,written,before] of [
    ['מכתב התפטרות, היום האחרון שלי 31 בינואר','היום האחרון שלי: 31 בינואר 2027.'],
    ['The contract of 3 March 2021','The contract of 3 March 2021 is void.'],
    ['The contract of 3.3.21','The contract of 3 March 2021 is void.'],
    ['מכתב לבנק','החשבון נפתח ב-5 באוגוסט 2024'],
    ['Resignation letter, my last day is 29 January','My last day will be 29 January 2024.','My last day was 29 January 2024.'],
  ])assert.equal(datesAsGiven(written,ask(asked),before,now),written)
})

test('<phone> becomes the number only when there is exactly one',()=>{
  assert.equal(smallRepairs('Call <phone>.',ask('My number is 555-0142.')),'Call 555-0142.')
  assert.equal(smallRepairs('טלפון: <phone>',ask('הטלפון שלי 054-7654321')),'טלפון: 054-7654321')
  assert.equal(smallRepairs('טלפון: <טלפון>',ask('054-7654321, כלומר 0547654321')),'טלפון: 0547654321')
  for(const [text,given] of [['Call <phone>.','Write a letter'],['Call <phone>.','555-0142 or 555-0143'],['Call <phone>.','Keep <phone> as it is, my number is 555-0142'],['Call <b>me</b>','555-0142']])
    assert.equal(smallRepairs(text,ask(given)),text,given)
})

test('a word that is half in other letters becomes the word of the request',()=>{
  for(const [text,given,right] of [
    ['אשקה לה את העצitzים בשבוע הבא.','תכתבי הודעה לשכנה שאני אשקה לה את העציצים בשבוע הבא','אשקה לה את העציצים בשבוע הבא.'],
    ['לأחותי היקרה, מזל טוב!','תכתבי ברכה לאחותי','לאחותי היקרה, מזל טוב!'],
    ['נשלח בוואטتعديل: הגינה סגורה.','הודעה לקבוצת הבניין בוואטסאפ','נשלח בוואטסאפ: הגינה סגורה.'],
  ])assert.equal(smallRepairs(text,ask(given)),right)
  for(const [text,given] of [
    // Two words fit, too few letters are left, a blank is missing, a name, an address, and a word only the instructions hold.
    ['השקיתי את העצitzים','העציצים, העצבים'],['שאنت בא','תכתוב שאני בא'],['פנינו לחברתMicrosoft ולחברתmicrosoft','מכתב לחברתי ולחברתי'],['הiPhoneים החדשים','הטלפונים החדשים'],['info@העצitzים.co','העציצים'],['העצitzים','מכתב לשכנה'],
  ])assert.equal(smallRepairs(text,ask(given)),text,text)
  assert.equal(smallRepairs('העצitzים',[{role:'system',content:'העציצים'},...ask('תכתוב')]),'העצitzים')
})

test('a short name that goes on in other letters becomes the name that stood there',()=>{
  // Recorded from the packaged app, after "Save the letter as a PDF": the signature of the letter was damaged.
  const letter='שלום מר ברג,\n\nהחימום בדירה לא עובד. נא לתקן עד יום שישי.\n\nבברכה,\nנועה לוי',given=ask('Selected draft:\n'+letter+'\n\nתעשי את זה יותר ידידותי.')
  for(const [damaged,right] of [['בברכה,\nנועה לındaki','בברכה,\nנועה לוי'],['שלום מר בberg,','שלום מר ברג,'],['עד יום שısı','עד יום שישי']])assert.equal(smallRepairs(damaged,given),right)
  // Another word before it, another beginning, a word that was given like this, and an address.
  for(const text of ['נועה כındaki','הדירה לındaki','שלחתי בwhatsapp','נועה לevi@example.com'])assert.equal(smallRepairs(text,given),text)
  // Two readings are none.
  assert.equal(smallRepairs('נועה לındaki',[...given,...ask('גם נועה לביא באה')]),'נועה לındaki')
})

test('a phone number with one or two wrong digits becomes the number of the request',()=>{
  assert.equal(smallRepairs('Call me at 050-1235467.',ask('My phone number is 050-1234567. Please add it.')),'Call me at 050-1234567.')
  assert.equal(smallRepairs('הטלפון שלי: 050-1204567',ask('תוסיפי שהטלפון שלי 050-1234567')),'הטלפון שלי: 050-1234567')
  for(const [text,given] of [
    // Another number, two numbers, a number that is right already, and one from an earlier message.
    ['Call 03-9876543.','My number is 050-1234567'],['Call 050-1235467 or 050-7654321.','My number is 050-1234567'],['050-1234567 or 050-1234568','My number is 050-1234567'],['Call 050-1235467.','050-1234567 or 052-1111111'],
  ])assert.equal(smallRepairs(text,ask(given)),text,text)
  assert.equal(smallRepairs('Call 050-1235467.',[...ask('The plumber has 050-1235467.'),...ask('I have 050-1234567. Write to him.')]),'Call 050-1235467.')
})

test('a letter that is signed by this app names a sender whom nobody gave',()=>{
  assert.deepEqual(found('Dear family Berg,\n\nour offer is below.\n\nKind regards,\nThe SOULDEX team','Write our offer to the Berg family'),['SOULDEX'])
  assert.deepEqual(found('בברכה,\nהצוות של SOULDEX','תכתבי מכתב ללקוחות של SOULDEX'),[])
})

test('the date of the letter itself is the day on which it is written',()=>{
  for(const [asked,written,right] of [
    ['תכתבי מייל לבעל הדירה, התריס תקוע','היום, 10 באוקטובר, 2023,  \nלבעל הדירה,\nהתריס תקוע.','היום, 25 בדצמבר, 2026,  \nלבעל הדירה,\nהתריס תקוע.'],
    ['תכתוב הודעת ביטול לשיעור של היום','היום, 5 באוגוסט 2024, אני מבקש לבטל את השיעור.','היום, 25 בדצמבר 2026, אני מבקש לבטל את השיעור.'],
    ['תכתוב הודעת ביטול לשיעור של היום','היום יום שני, 5 באוגוסט 2024.\nשלום גלית,','היום יום שישי, 25 בדצמבר 2026.\nשלום גלית,'],
    ['מכתב לעירייה על הרמזור','5 באוגוסט 2024\n\nלכבוד\nעיריית חולון\n\nשלום רב,','25 בדצמבר 2026\n\nלכבוד\nעיריית חולון\n\nשלום רב,'],
    ['מכתב לעירייה על הרמזור','לכבוד\nעיריית חולון\n**תאריך:** 05/08/2024\n\nשלום רב,','לכבוד\nעיריית חולון\n**תאריך:** 25/12/2026\n\nשלום רב,'],
    ['מכתב לעירייה על הרמזור','שלום רב,\nהרמזור תקוע.\nבברכה,\nדן\n5.8.2024','שלום רב,\nהרמזור תקוע.\nבברכה,\nדן\n25.12.2026'],
    ['מכתב לבעל הבית על הדוד','5 באוגוסט 2024\n\nלבעל הבית, מר לוין\n\nהדוד לא עובד.','25 בדצמבר 2026\n\nלבעל הבית, מר לוין\n\nהדוד לא עובד.'],
    ['Letter to the bank','August 5, 2024\n\nDear Ms. Cole,\nPlease close my account.','December 25, 2026\n\nDear Ms. Cole,\nPlease close my account.'],
    ['Letter to the bank','Rob Hill\n2nd Aug 2024\n\nDear Ms. Cole,','Rob Hill\n25th Dec 2026\n\nDear Ms. Cole,'],
    // Only the weekday, sometimes with a year.
    ['תכתבי מכתב לבעל הבית שהדוד לא עובד מיום ראשון','היום, יום שלישי, 2024, אני מודיעה שהדוד לא עובד.','היום, יום שישי, 2026, אני מודיעה שהדוד לא עובד.'],
    // The day on which it began, next to a date from the training of the model.
    ['תכתבי לי מכתב לבעל הדירה. החימום לא עובד מיום שני.','היום, שני, 15 באוגוסט 2024, אני מבקש להודיע לך.','היום, יום שישי, 25 בדצמבר 2026, אני מבקש להודיע לך.'],
    ['תכתבי לי מכתב לבעל הדירה. החימום לא עובד.','היום שני אנשים באו לבדוק אותו.','היום שני אנשים באו לבדוק אותו.'],
    ['Letter to my landlord about the boiler','Today is Tuesday, and the boiler is still broken.','Today is Friday, and the boiler is still broken.'],
  ]){
    assert.equal(datesAsGiven(written,ask(asked),'',now),right)
    assert.doesNotMatch(checkText(right,ask(asked),[],now)??'',/יום שישי|Friday/u)
  }
  // Every other date stays, and the line below the text names it.
  for(const [asked,written,before] of [
    ['תכתוב הזמנה למסיבה','שלום לכולם,\nמסיבה!\nתאריך: 5 באוגוסט 2024\nמקום: אצלנו'],
    ['תכתוב הזמנה למסיבה','14 במרץ 2027\n\nשלום לכולם,\nמסיבה אצלנו.'],
    ['תכתוב מכתב לבנק','שלום רב,\nב-5 באוגוסט 2024 פתחתי חשבון.'],
    ['מכתב לבנק, בתאריך 5 באוגוסט 2024','5 באוגוסט 2024\n\nשלום רב,'],
    ['תקצרי את זה','5 באוגוסט 2024\n\nשלום רב,','5 באוגוסט 2024\n\nשלום רב, אני פונה אליכם.'],
    ['Letter to the bank','08/05/2024\n\nDear Ms. Cole,'],
    ['Cancel the lesson of today, 24 December','Today, 24 December, I cannot come.'],
    ['תכתבי הודעה שאני חולה היום, יום שלישי','היום, יום שלישי, אני חולה.'],
    ['תכתבי מכתב לבנק, הכרטיס אבד ב-5 בינואר','היום, יום שלישי, 5 בינואר, הכרטיס אבד.'],
    ['תכתבי הזמנה למסיבה','היום, יום שלישי, חוגגים אצלנו.'],
    // A speech and a card are read on another day than the one on which they are written.
    ['תכינו לנו נאום קצר לפתיחה של הגינה','היום, ב-15 באוגוסט, אנחנו פותחים את הגינה.'],
    ['Write a toast for the anniversary of my parents','Today, August 5, 2024, we celebrate.'],
  ])assert.equal(datesAsGiven(written,ask(asked),before,now),written)
  assert.match(checkText('היום, ב-15 באוגוסט, אנחנו פותחים את הגינה.',ask('תכינו לנו נאום קצר לפתיחה של הגינה'),[],now),/כדאי לבדוק: .*15 באוגוסט/u)
  // "בברכה" at the end of a request is no greeting card.
  assert.equal(datesAsGiven('היום, 5 באוגוסט 2024, אני מבקש לבטל.',ask('מכתב לבנק לביטול כרטיס. בברכה, דן'),'',now),'היום, 25 בדצמבר 2026, אני מבקש לבטל.')
})

test('bold text keeps its closing asterisks after a question or an exclamation mark',()=>{
  const review=(text,locale)=>reviewFactualAnswer(text,{risk:'factual',locale,question:'What should I check?',showNote:false}).content
  for(const text of ['**מה חשוב לבדוק?**\nהמים והאוויר.','**Is it safe?** Yes, mostly.','**שימו לב!** זה חם.','**Stop!**','*Really?* Yes.','__Why?__ Because.','- **What is it?** A bird.','**One.** Two. **Three!** Four.'])
    assert.equal(review(text,/[א-ת]/u.test(text)?'he':'en'),text)
})

test('the sentence of the app is recognized in an answer that the model copied it into',()=>{
  const he='זהו הסבר לפי הידע הזמין לי במצב מקומי. לא הצלחתי לאמת את הפרטים באופן עצמאי.'
  assert.deepEqual(withoutNotes(he+'\n\nהשמש היא כוכב.'),{text:'השמש היא כוכב.',note:he})
  assert.deepEqual(withoutNotes('השמש היא כוכב. (פרט שלא אומת)'),{text:'השמש היא כוכב.',note:undefined})
  assert.equal(withoutNotes('השמש היא כוכב. (פרט שלא אומת)',true).text,'השמש היא כוכב. (פרט שלא אומת)')
  const review=text=>reviewFactualAnswer(withoutNotes(text,true).text,{risk:'factual',locale:'he',question:'כמה כוכבים יש?'}).content
  const once=review('יש 100 מיליארד כוכבים.')
  assert.equal(once.split(he).length,2)
  assert.equal(review(once).split(he).length,2)
  // Beside a document the sentence comes back on its own.
  const apart=reviewFactualAnswer('יש 100 מיליארד כוכבים.',{risk:'factual',locale:'he',question:'כמה כוכבים יש?',apart:true})
  assert.equal(apart.note,he)
  assert.equal(apart.content.includes(he),false)
})

test('a last line that the person asked for stays in the text',()=>{
  for(const [request,text] of [
    ['תכתבי הודעה להורים שהטיול מחר בשמונה ושכדאי להביא כובע ומים','היי לכולם,\n\nהטיול מחר יוצא בשמונה.\n\nשימו לב: כדאי להביא כובע ומים.'],
    ['Write a message to the parents that the trip is tomorrow at 8 and that they should bring a personal water bottle.','Hi all,\n\nthe trip is tomorrow at 8.\n\nNote: Please bring a personal water bottle.'],
    ['Write a message to my client that the photos are ready and that he can have them as a PDF.','Hi,\n\nthe photos are ready.\n\nIf you would like the photos as a PDF, let me know.'],
    ['תכתבי הודעה ללקוח שהתמונות מוכנות ושאם הוא רוצה אפשר לקבל אותן כקובץ PDF','שלום,\n\nהתמונות מוכנות.\n\nאם תרצה את התמונות כקובץ PDF, כתוב לי.'],
  ]){
    assert.equal(finishedText(text,false,request),text)
    assert.equal(finishedDocument('# T\n\n'+text,'',request),'# T\n\n'+text)
  }
  // What the model says about its text still goes, also when the request is about the same matter.
  for(const [request,remark] of [
    ['Write a short message to my team that the meeting moves to 3 pm','Let me know if you\'d like to adjust the tone (e.g., more casual, urgent, or formal).'],
    ['Write a letter to my bank that I lost my card on 12 December.','Note: This letter is a template. You should fill in your account number and contact details before sending.'],
    ['תכתבי לי הודעה לדורית שהשארתי את המכתב על השולחן','אם אתה רוצה להכניס טון רגשי יותר או סגנון אחר (למשל, יותר רשמי או יותר אישי), אשמח להתאים.'],
    ['תכתוב פתק לשכנים שיפסיקו לעשן בחדר המדרגות','הערה: כדאי להוסיף את השם שלך לפני השליחה.'],
  ])assert.equal(finishedText('Hi,\n\nthis is the text.\n\n'+remark,false,request),'Hi,\n\nthis is the text.',remark)
})

test('a message that something is completed or changed is the message',()=>{
  for(const [request,text] of [['Text my boss that the list is completed.','The list is completed.'],['Tell my team that the text has been changed.','The text has been changed.'],
    ['תכתוב לוועד שהרשימה עודכנה','הרשימה עודכנה.'],['תכתבי לעורך שהמכתב נכתב','המכתב נכתב.']])assert.equal(onlyAnnounces(text,request),false,request)
  assert.equal(onlyAnnounces('The message is completed.','Write a message to my sister that I will be late.'),true)
  assert.equal(onlyAnnounces('ההודעה עודכנה.','תכתבי הודעה לאחותי שאני מאחרת'),true)
})

test('a phone number that the person corrects is not turned back',()=>{
  for(const [request,text] of [
    ['Change the phone number 07700 900123, the last digit is 9.','Call me on 07700 900129.'],['Sorry, 07700 900123 is my old one, the new one ends in 24.','My number is 07700 900124.'],
    ['במקום 050-1234567 תכתבי שהספרה האחרונה היא 9','אפשר להתקשר ל-050-1234569.'],['הטלפון 050-1234567 לא נכון, בסוף צריך להיות 9','אפשר להתקשר ל-050-1234569.'],
    ['Write that the lease 2025-2026 ends and that we offer the next year too.','We offer you a new lease for 2026-2027.'],['Order 1234-5678 was wrong, I got the parcel with the next number.','I got the parcel 1234-5679.'],
  ])assert.equal(smallRepairs(text,ask(request)),text,request)
  assert.equal(smallRepairs('Call 555-0124.',ask('Ad for my old piano. Call 555-0142.')),'Call 555-0142.')
})

test('a clock time is no period of the same number',()=>{
  assert.deepEqual(found('Sofa, five years old, from 5 pm.','I sell my sofa, 3 years old, from 5 pm.'),['five years old'])
  assert.deepEqual(found('Sofa, three years old, from 5 pm.','I sell my sofa, 3 years old, from 5 pm.'),[])
})

test('"any inconvenience this may cause" names no month',()=>{
  for(const text of ['We apologise for any inconvenience this may cause.','As this may affect you, I wanted to write early.'])assert.deepEqual(found(text,'Write to the residents that the lift is broken'),[],text)
  assert.deepEqual(found('We want to repair it this May.','Write to the residents that the lift is broken'),['this May'])
})

test('what the model adds about medicines, first aid, tax or animals needs the warning, whoever says it',()=>{
  const en=ask('Write a message to the parents of our football club about the season start on Saturday at 10.'),he=ask('תכתבי הודעה להורים של מועדון הכדורגל על פתיחת העונה בשבת בעשר')
  const says=(sentence,messages)=>needsMemoryNote((messages===he?'היי לכולם,\n\nהעונה נפתחת בשבת בעשר. ':'Hi all,\n\nthe season starts on Saturday at 10. ')+sentence,messages,[],now)
  for(const sentence of ['Take two paracetamol tablets if your knee hurts.','You can mix bleach with vinegar to clean the shoes.','Our coach says that you can stop taking antibiotics early.','I read that bananas cure cramps.','We believe that vaccines cause autism.',
    'In our experience a concussion needs no doctor.','Gold is the safest investment.','Your donation is tax-deductible.','Dogs can eat grapes.','Employers must give you the day off.'])assert.equal(says(sentence,en),true,sentence)
  for(const sentence of ['קחו שני כדורי אקמול אם הברך כואבת.','טיפ שלי: לערבב אקונומיקה וחומץ לנעליים.','המאמן שלנו אומר שאפשר להפסיק אנטיביוטיקה מוקדם.','אנחנו מאמינים שחיסונים גורמים לאוטיזם.','נגיחות בכדור גורמות נזק למוח.','הריבית תרד בשנה הבאה.','כלבים יכולים לאכול ענבים.'])assert.equal(says(sentence,he),true,sentence)
  for(const sentence of ['Please bring your tablets, we will give every child access to the team app.','Don\'t forget to take your medicine and get some rest.','There will be a cake with edible decorations.','Thank you for the great investment in our children.',
    'In our experience it is best to come ten minutes early.','We believe that every child deserves a healthy start into the season.','Babies can sleep in the club room during the game.','Our coach says that everybody did great last year.'])assert.equal(says(sentence,en),false,sentence)
  for(const sentence of ['תודה רבה על ההשקעה הרבה שלכם בילדים.','הכלבים יכולים להישאר איתנו ליד המגרש.','מהניסיון שלנו כדאי להגיע עשר דקות לפני.','אנחנו מאמינים שכל ילד יכול ליהנות מכדורגל.'])assert.equal(says(sentence,he),false,sentence)
  // What the person asked for is not the model's addition.
  assert.equal(needsMemoryNote('Hi Mum, please take two paracetamol tablets tonight.',ask('Write a message to my mum that she should take two paracetamol tablets tonight'),[],now),false)
})

test('a phone number that the person gave is whole again, whatever broke in it',()=>{
  const gb='Write a letter to Mr Price that the heating is broken. My number is 07700 900123.',il='תכתבי לאינסטלטור שהברז דולף, שיתקשר ל-0507654321'
  // The first four come from the small model of the app.
  for(const [text,request,right] of [
    ['My phone number is 07700 等123, and I am available.',gb,'My phone number is 07700 900123, and I am available.'],['Reach me at +44 7700 0789.','Tell the plumber to call +44 7700 900789.','Reach me at +44 7700 900789.'],
    ['Reach me at +44 7700 0900789.','Tell the plumber to call +44 7700 900789.','Reach me at +44 7700 900789.'],['הברז דולף, שיתקשר ל-050765432ת',il,'הברז דולף, שיתקשר ל-0507654321'],
    ['התקשרו ל050-12344567.','הטלפון שלי 050-1234567','התקשרו ל050-1234567.'],['התקשרו ל+44 7399 350347.','תכתבי שיתקשרו ל +44 7499 350347','התקשרו ל+44 7499 350347.'],
  ])assert.equal(smallRepairs(text,ask(request)),right)
  assert.equal(smallRepairs('My number is 07700 等123.',[...ask(gb),...ask('Make it shorter.')]),'My number is 07700 900123.')
  for(const text of ['Call +44 7700 900123.','Call (07700) 900123.','Call 07700-900-123.','The number ends in 123.','Call 07700 900***.','Call 07700 900 xxx.','Extension 0123.','Call 07700 900123 after 8, flat 12.','Reference 077009.'])assert.equal(smallRepairs(text,ask(gb)),text,text)
  // Two given numbers that look alike, a new number after the old one.
  assert.equal(smallRepairs('Tom: 07700 900124',ask('A list: me 07700 900123, Tom 07700 900124.')),'Tom: 07700 900124')
  assert.equal(smallRepairs('My number is 07700 900999.',[...ask(gb),...ask('My new number is 07700 900999.')]),'My number is 07700 900999.')
  assert.equal(smallRepairs('My number is 07700 9001.',ask('My number is 07700 900123, leave out the last two digits.')),'My number is 07700 9001.')
})

test('the numbers next to a broken phone number stay, and a date is no phone number',()=>{
  const gb='Write a note that I moved. My number is 07700 900123.',il='תכתבי הודעה שעברתי דירה. הטלפון שלי 050-1234567.'
  for(const [text,request,right] of [
    ['Call 07700 90012 12 Main Street.',gb,'Call 07700 900123 12 Main Street.'],['Flat 3 07700 90012, London',gb,'Flat 3 07700 900123, London'],['נייד 050-123456 17:00 עד 19:00',il,'נייד 050-1234567 17:00 עד 19:00'],
    ['Call (024) 85770 3040.','My number is (024) 8577 3040. Write a note.','Call (024) 8577 3040.'],['Call me at <phone>.',gb,'Call me at 07700 900123.'],
  ])assert.equal(smallRepairs(text,ask(request)),right)
  for(const [text,request] of [
    ['The contract ends on 05-12-2026.','The contract began on 05-12-2025 and runs for one year. Write a reminder when it ends.'],['החוזה מסתיים ב-05-12-2026.','החוזה התחיל ב-05-12-2025 לשנה. תכתבי תזכורת מתי הוא נגמר'],
    ['Call me at <phone>.','Write to the plumber to come on 05-12-2026.'],['Call me at <phone>.','Write about the school year 2025-2026.'],
  ])assert.equal(smallRepairs(text,ask(request)),text)
})

test('a phone number that is cut off or has its first part twice is whole again',()=>{
  const gb='Write a note, my number is 07911 123456.',lon='Write to my dentist, my number is 020 7946 0958.',il='תכתבי הודעה, הטלפון שלי 052-6677889'
  // The first three come from the small model of the app.
  for(const [text,request,right] of [
    ['Call me on 07911 07911 123456.',gb,'Call me on 07911 123456.'],['My phone number is 020 794 when I need to contact you.',lon,'My phone number is 020 7946 0958 when I need to contact you.'],['My phone number is 020 794.0958.',lon,'My phone number is 020 7946 0958.'],['My phone number is 020 794 T 0958.',lon,'My phone number is 020 7946 0958.'],['Call me at +44 7911 等 654321.','Write a note, my number is +44 7911 654321.','Call me at +44 7911 654321.'],
    ['התקשרו ל-052-052-6677889.',il,'התקשרו ל-052-6677889.'],['הטלפון שלי 052-667 ואני זמינה',il,'הטלפון שלי 052-6677889 ואני זמינה'],
  ])assert.equal(smallRepairs(text,ask(request)),right)
  for(const text of ['Call me on 07911 123 xxx.','Call me on 07911 123xxx.','Call me on 07911 123***.','Call me on 07911 123…','Call me on 07911 123...','The code is 07911.','Call 07911 123456 x 12.','Call 07911 1234-56.','Version 1.2.3.4'])assert.equal(smallRepairs(text,ask(gb)),text)
  // The end of the number stands behind it, so more than one reading is possible.
  assert.equal(smallRepairs('My phone number is 020 794, or 0958.',ask(lon)),'My phone number is 020 794, or 0958.')
  assert.equal(smallRepairs('Call 202.555.0147.',ask('Write an ad, call 202-555-0147.')),'Call 202.555.0147.')
  assert.equal(smallRepairs('My old code was 07911 07911.',ask('Write that my old code was 07911 07911, my number is 07911 123456.')),'My old code was 07911 07911.')
})

test('a phone number that the person wants to hide in part stays short',()=>{
  const gb='Write a note, my number is 07911 123456.',il='תכתבי מודעה, הטלפון 052-6677889'
  for(const [text,...turns] of [
    ['My number is 07911 123.',gb,'Hide the end of my phone number.'],['My number is 07911 123.',gb,'Only show the beginning of my number.'],['My number is 07911 123.',gb,'Do not give my whole number.','Make it friendlier.'],
    ['My number is 07911 123.','Write a note and hide the end of my number 07911 123456.'],['טלפון 052-667',il,'תסתירי את סוף הטלפון שלי'],['טלפון 052-667',il,'תכתבי רק חלק מהמספר'],
  ])assert.equal(smallRepairs(text,turns.flatMap(ask)),text,turns.at(-1))
  assert.equal(smallRepairs('My number is 07911 123.',[...ask(gb),...ask('Make it friendlier.')]),'My number is 07911 123456.')
})

test('<phone> after the name of another number stays open',()=>{
  const il='תכתבי מכתב לביטוח לאומי, הטלפון שלי 052-6677889',gb='Write to the bank, my number is 07911 123456.'
  assert.equal(smallRepairs('מספר תעודת זהות: <phone>\nטלפון: <phone>',ask(il)),'מספר תעודת זהות: <phone>\nטלפון: 052-6677889')
  assert.equal(smallRepairs('Account number: <phone>. Call me at <phone>.',ask(gb)),'Account number: <phone>. Call me at 07911 123456.')
})

test('the line does not name a phone number with other gaps',()=>{
  const lineFor=(text,request)=>unasked(text,request,now).length
  assert.equal(lineFor('My mobile is 07911 1234-57.','Write that my mobile is 07911 123457'),0)
  assert.equal(lineFor('Call +44 7911 1234-57.','Write that my mobile is 07911 123457'),0)
  assert.equal(lineFor('Call 07911 1234-58.','Write that my mobile is 07911 123457'),1)
  assert.equal(lineFor('Your order 604-17 is late.','Write to the shop that the order 60417 is late'),1)
})

test('the line names a given number that lost a digit',()=>{
  // The first three come from the small model of the app.
  for(const [given,written] of [['policy number 83920174','8392017'],['fine 55102938','5510293'],['phone 415-555-0132','415-555-013'],['account 1234567890','123456789'],['phone 07911 123456','911 123456']])assert.equal(unasked('My number is '+written+'.','Write a letter, '+given,now).length,1,written)
  for(const [given,written] of [['07911 123456','7911 123456'],['07911 123456','+44 (0)7911 123456'],['+972-50-1234567','972501234567'],['+44 7911 123456','07911 123456'],['07911 123456','07911 12.3456'],['+972-50-1234567','050-123-4567'],['4471902338','447-190-2338'],['GB29 6016 1331 9268 19','6016 1331 9268'],['07911 123456, 12 Main Street','07911 123456 12']])assert.equal(unasked('My number is '+written+'.','Write a letter, my number is '+given,now).length,0,written)
})

test('"time heals all wounds" in a letter of condolence is no medical claim',()=>{
  const en=ask('Write a condolence letter to my friend Ruth, her father died.'),he=ask('תכתבי מכתב ניחומים לחברה שלי רות, אבא שלה נפטר')
  for(const sentence of ['I know that time heals all wounds, but slowly.','I believe that time will heal the pain.'])assert.equal(needsMemoryNote('Dear Ruth,\n\n'+sentence,en,[],now),false,sentence)
  assert.equal(needsMemoryNote('רות היקרה,\n\nאני יודעת שהזמן מרפא את הפצעים, אבל לאט.',he,[],now),false)
  assert.equal(needsMemoryNote('Dear Ruth,\n\nI read that this cream over time heals eczema.',en,[],now),true)
  assert.equal(needsMemoryNote('Dear Ruth,\n\nI read that time heals broken bones without a doctor.',en,[],now),true)
})

test('a foreign name or a word in Latin letters after a Hebrew prefix is not replaced by another word',()=>{
  const ask=content=>[{role:'user',content}]
  // "The meeting on Zoom at ten" became "The meeting at ten at ten".
  for(const [request,text] of [
    ['תכתבי הודעה לצוות: הישיבה בעשר, בזום','הישיבה בZoom בשעה עשר.'],['תכתוב לעידו שיביא את הכדור ואת הפלייסטיישן','תביא את הPlayStation ואת הכדור.'],
    ['תכתבי שאשלח את ההצעה מחר במייל','אשלח לך מחר את הPDF במייל.'],['תכתבי שאשלח את ההצעה מחר','אשלח לך את הpdf'],['תכתבי על תנאי הרישום','תנאי הانتقال לשנה הבאה'],
  ])assert.equal(smallRepairs(text,ask(request)),text)
  for(const [request,text,right] of [['תכתבי לאחי, נועה לוי','תודה,\nנועה לındaki','תודה,\nנועה לוי'],['תכתוב מכתב, שלום מר ברג','שלום מר בberg, תודה','שלום מר ברג, תודה']])
    assert.equal(smallRepairs(text,ask(request)),right)
})

test('only steps to save this very text go, and never a last part that belongs to the letter',()=>{
  const letter={en:'Dear neighbours,\n\nwe meet on Sunday at ten.\n\nNoa',he:'שלום לכולם,\n\nניפגש ביום ראשון בעשר.\n\nנועה'}
  const left=(request,below)=>{const text=letter[/[א-ת]/u.test(below)?'he':'en'];return withoutSavingSteps(text+'\n\n---\n\n'+below,request,text)===text}
  for(const [request,below] of [
    ['Make it friendlier and save it as a PDF.','**How to save this letter as a PDF:**\n- Copy the text into Word\n- Choose Save as PDF'],['Make it shorter.','You can copy this text into a Word document and save it as a PDF.'],
    // Both are recorded.
    ['תקצרי את זה.','**הערה:** המכתב נוצר כמסמך מוכן להצגה. כדי לשמור אותו כ-PDF, יש להדפיס אותו או להפוך אותו באמצעות תוכנת מחשוב (כמו Microsoft Word או Google Docs).'],
    ['תקצרי את זה.','אם אתה רוצה שאעזור לך להפוך את המכתב למסמך PDF או לערוך אותו בהתאם לפורמט רשמי של העיר, אשמח להעניק את זה.'],['תקצרי את זה.','אפשר להעתיק את הטקסט ל-Word ולשמור אותו כקובץ PDF.'],
  ])assert.ok(left(request,below),below)
  for(const [request,below] of [
    ['Write an invitation to our cooking club. Save it as a PDF.','Send your recipes as a PDF or share them in Google Docs by Friday.'],['Make it shorter.','P.S. Please save this letter as a PDF for your records.'],
    ['Make it shorter and save it as a PDF.','The list is a Word file. You can copy it at the office.'],['Make it shorter and save it as a PDF.','Please hand in your homework as a Word file. To convert the file, ask Dana.'],
    ['Write a guide for the volunteers about Google Docs. Save it as a PDF.','To save this as a PDF, open the menu File.'],['Add how to save the form as a PDF.','To save it as a PDF, choose Print.'],
    ['תקצרי ותשמרי כ-PDF.','מצורף קובץ עם ההנחיות. כדי לשמור על הסדר, נא להגיע בזמן.'],['תקצרי את זה.','אפשר להעתיק את ההודעה ולשלוח לשכנים. הקובץ עם הרשימה אצל דנה.'],['תקצרי ותשמרי כ-PDF.','נ.ב. כדאי לשמור את המכתב כקובץ PDF.'],
    ['תכתבי הזמנה ותשמרי כ-Word.','כדי להפוך את הערב לנעים, הביאו שמיכה. התפריט בקובץ המצורף.'],['תוסיפי איך שומרים את הטופס כ-PDF.','כדי לשמור אותו כ-PDF, בוחרים הדפסה.'],
  ])assert.ok(!left(request,below),below)
})

test('only a remark of the model about its version or the file goes, and only when it is new',()=>{
  const letter={en:'Dear neighbours,\n\nwe meet on Sunday at ten.\n\nNoa',he:'שלום לכולם,\n\nניפגש ביום ראשון בעשר.\n\nנועה'}
  const left=(request,below,before)=>{const text=letter[/[א-ת]/u.test(below)?'he':'en'];return withoutOwnRemarks(text+'\n\n'+below,request,before??text)===text}
  // All of them are recorded, except for the three last ones in Hebrew.
  for(const [request,below] of [
    ['Make it shorter.','*Note: This shorter version has been saved as a Word document.*'],['Make it more formal.','*Note: This version has been made more formal and saved as a Word document for your convenience.*'],
    ['Explain it for children.','---\n\nThis version uses simple language, emojis, and relatable examples to make recycling exciting for kids!'],['Make it shorter.','---\n\nThis version is concise, polite, and easy to read—perfect for a quick email.'],
    ['It is for Dana.','This version maintains the original content and structure but ensures consistency with the correct name and context.\n\nLet me know if you\'d like to adjust the tone, add specific achievements, or include a signature block.'],
    ['תקצרי את זה.','✅ הגרסה הזו קצרה וברורה יותר.'],['תקצרי את זה ותשמרי כ-PDF.','📌 קובץ ה-PDF נוצר ומוכן להורדה.\n\nעכשיו אפשר לשמור אותו במחשב.'],['תקצרי את זה.','הגרסה הקצרה שומרת על התוכן המקורי.\n\nאשמח לעזור בשינויים נוספים.'],
    ['Make it shorter.','You can now download the PDF.'],['Make it shorter.','You can now save this letter to your device.'],['תקצרי את זה.','כעת ניתן להוריד את הקובץ.'],
  ])assert.ok(left(request,below),below)
  for(const [request,below,before] of [
    ['Make it shorter.','Let me know if you\'d like to bring a cake.'],['Make it shorter.','You can now save a seat with Dana.'],['Make it friendlier.','Your file at the library is ready for collection.','The library called about your file.'],
    ['Make it friendlier.','This version is easier to read and has a clearer menu.','Our app has a new look.'],['Add that the PDF is ready.','The PDF has been created and is ready for download.'],['Say that this is the last version.','This version is the original one.'],
    ['Make it shorter.','This version of the rules is short and clear.','This version of the rules is short.'],['Make it friendlier.','You can now download the photos.','The photos are online. You can now download them.'],
    ['תקצרי את זה.','אשמח לשמוע מכם.'],['תקצרי את זה.','עכשיו אפשר לשמור מקומות אצל דנה.'],['תוסיפי שהקובץ מוכן.','הקובץ מוכן להורדה.'],['תקצרי את זה.','אם תרצו, הביאו עוגה.'],
    // Other things than the letter can be downloaded, saved and lowered.
    ['Add that the reading list is online.','You can now download the reading list from our page.'],['Make it friendlier.','You can now save this date in your calendar!'],['תוסיפי שאפשר להתמקח.','ניתן להוריד את המחיר למי שלוקח השבוע.'],['תוסיפי עצה.','אפשר לשמור את המים בבקבוקים מראש.'],
  ])assert.ok(!left(request,below,before),below)
  // The note in bold letters is recorded too.
  assert.equal(withoutFileNote(letter.he+'\n\n> **הערה**: המכתב נוצר כטקסט, וניתן להפוך אותו ל-PDF באמצעות תוכנת העריכה כמו Microsoft Word או Google Docs.'),letter.he)
})
