import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

// Letters and sentences of the review of 0.76. One rule for every test: only the places that the person named may differ,
// everything else is equal letter by letter. Where it is not clear what is meant, the letter stays as it is.
const compiler=await rolldown({platform:'node',input:'review',plugins:[{name:'review',
  resolveId(id){if(id==='review')return process.cwd()+'/src/chat/review-test.ts'},
  load(id){if(id.endsWith('review-test.ts'))return "export {correction} from './correction';export {discountIn,withDiscount} from './discount'"}
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {correction,discountIn,withDiscount}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const he=text=>/[א-ת]/u.test(text)
const ask=(message,doc)=>correction(message,doc,he(message))??(wish=>wish&&withDiscount(doc,wish,he(message)))(discountIn(message,doc))
/** `pairs` are the only places that may differ: [old, new], each of them once in the letter, title and text together. */
function check(message,doc,...pairs){
  const result=ask(message,doc),now=result?.doc??doc
  let expected=doc.title+'\n'+doc.body
  for(const [old,next] of pairs){
    assert.equal(expected.split(old).length,2,'the test names one place: '+old)
    expected=expected.replace(old,()=>next)
  }
  assert.equal(now.title+'\n'+now.body,expected,`${message}\n${result?.content??'(goes to the model)'}`)
  return result?.content??''
}
const stays=(message,doc)=>check(message,doc)
const letter=(body,title='Letter')=>({title,body})

const visit=letter(`Dear Dana Levi,

Thank you for your visit on Monday. The next meeting is at 10:00 in our office.

Kind regards,
Rachel Green`)
const visitHe=letter(`שלום דנה לוי,

תודה על הביקור ביום שני. הפגישה הבאה תהיה בשעה 10:00 במשרד שלנו.

בברכה,
רחל גרין`,'מכתב')

test('"This is for Noa Cohen" is about the reader and never signs the letter',()=>{
  for(const message of ['This is for Noa Cohen.','This is to Noa Cohen.','This is about Noa Cohen.','This is actually for Noa Cohen.','I am with Noa Cohen.',"I'm at Noa Cohen's.",'This is for Ms. Cohen.']){
    const body=ask(message,visit)?.doc?.body??visit.body
    assert.ok(body.endsWith('\n\nKind regards,\nRachel Green'),message+'\n'+body)
  }
  for(const message of ['המכתב מיועד לנועה כהן','המכתב מיועד לנועה כהן.','המכתב מופנה לנועה כהן','המכתב ממוען לנועה כהן','זה מכתב לנועה כהן','זה מיועד לנועה כהן']){
    const body=ask(message,visitHe)?.doc?.body??visitHe.body
    assert.ok(body.endsWith('\n\nבברכה,\nרחל גרין'),message+'\n'+body)
  }
})
test('a short form or a verb in front is no part of the new name',()=>{
  const dana=letter('Dear Dana,\n\nThe keys are on the table.\n\nLove,\nRuth')
  check("She's Dina, not Dana.",dana,['Dear Dana','Dear Dina'])
  stays('Ask Dina, not Dana.',dana)
  check("I'm Ruthie, not Ruth.",dana,['Love,\nRuth','Love,\nRuthie'])
  // An order may be for the reader. It is asked, and "Bring Alexa" is never the name.
  stays('Bring Alexa, not Alex.',letter('Hi Sam,\n\nPlease bring Alex. The soup is ready.\n\nSee you,\nMia'))
})
test('a Hebrew sentence behind the name is no part of the name',()=>{
  for(const [message,name,next] of [['יעל באה מחר, לא אור','אור','יעל'],['רוני נוסע ברכבת, לא רון','רון','רוני'],['דינה הזמינה, לא דנה','דנה','דינה'],['ירון שר, לא רון','רון','ירון']]){
    const doc=letter(`היי ${name},\n\nהעוגה מוכנה.\n\nנשיקות,\nמאיה`,'הודעה'),body=ask(message,doc)?.doc?.body??doc.body
    assert.ok(body===doc.body||body===doc.body.replace(name,next),message+'\n'+body)
  }
})
test('a Hebrew place keeps its small word once',()=>{
  const doc=letter('שלום לכולם,\n\nהפגישה תתקיים בתל אביב ביום שלישי בשעה 18:00.\n\nבברכה,\nשירה','הזמנה')
  check('הפגישה בחיפה, לא בתל אביב',doc,['תתקיים בתל אביב','תתקיים בחיפה'])
  const picnic=letter('שלום לכולם,\n\nהפיקניק יהיה בגן סאקר ביום שישי.\n\nבברכה,\nשירה','הזמנה'),body=ask('בפארק הירקון, לא גן סאקר',picnic)?.doc?.body??picnic.body
  assert.ok(!/ב[בל]פארק|לבפארק/u.test(body),body)
  check('הכתובת היא רבי עקיבא 53, לא השקד 19',letter('שלום,\n\nהדירה ברחוב השקד 19, החניה ברחוב הגפן 83.\n\nתודה,\nשירה','דירה'),['השקד 19','רבי עקיבא 53'])
})
test('the place of the party moves, and not the sister, the station or the person',()=>{
  const party=letter(`Hi all,

The party is in Boston on Saturday. My sister lives in Boston too. We meet at Boston Station at 18:00.

Love,
Ella`)
  const said=check('The party is in Chicago, not in Boston.',party,['party is in Boston','party is in Chicago'])
  assert.match(said,/Boston/)
  stays("I'm in Chicago, not in Boston.",party)
  stays('I live in Chicago, not in Boston.',party)
  stays('אני גרה בחיפה, לא בתל אביב',letter('שלום,\n\nהמסיבה בתל אביב ביום שישי.\n\nנשיקות,\nאלה','הזמנה'))
})
test('somebody else with the same word in the name is left alone',()=>{
  const doc=letter(`Dear neighbours,

Grant Lane from the third floor has the key. Ask Grant if you need help.

Best regards,
Eve Grant`)
  check('Cliff Wood instead of Grant Lane',doc,['Grant Lane','Cliff Wood'],['Ask Grant','Ask Cliff'])
  check('תחליף את כרמל ביובל',letter('שלום,\n\nהמים יהיו סגורים ברחוב כרמל 60. המפתח אצל כרמל דגן.\n\nבברכה,\nנגה','הודעה'),['אצל כרמל','אצל יובל'])
  check('שמי מיכאל סלע',letter('לכבוד דינה מור וענבל שגב,\n\nהפגישה ביום שני.\n\nבברכה,\nמור כץ','מכתב'),['מור כץ','מיכאל סלע'])
  check('Sign it with Austin Cohen',letter('Dear Ms. Rose,\n\nI would like to invite Hannah Rose to our meeting.\n\nBest regards,\nRose Nakamura'),['Rose Nakamura','Austin Cohen'])
  const school=letter('Dear parents,\n\nMark helps us on Friday. We meet in front of Mark Twain School.\n\nThank you,\nIris')
  check('His name is Matt, not Mark.',school,['Mark helps','Matt helps'])
  const street=letter('שלום,\n\nהרצל מחכה לך ברחוב הרצל 5.\n\nתודה,\nנגה','הודעה')
  check('קוראים לו ויצמן, לא הרצל',street,['הרצל מחכה','ויצמן מחכה'])
})
test('one half of a name leaves the other half',()=>{
  const doc=letter('Dear Mr. Stone,\n\nThe chairs arrived.\n\nYours sincerely,\nSusan Young')
  check('My last name is Klein.',doc,['Susan Young','Susan Klein'])
  check('My first name is Susanne.',doc,['Susan Young','Susanne Young'])
  stays('My name is Hannah.',letter('Dear Mr. Stone,\n\nThe chairs arrived.\n\nLove,\nAnna and Ben'))
})
test('the name above another signature is told',()=>{
  const doc=letter('Dear Mr. Stone,\n\nThe chairs arrived.\n\nYours sincerely,\nWill Park')
  assert.match(check('My name is Malcolm MacLeod.',doc,['Will Park','Malcolm MacLeod  \nWill Park']),/“Will Park” still stands below it/)
})
test('what is no correction changes nothing',()=>{
  const free=letter('Dear Olivia,\n\nThe workshop is on Thursday at 9:00. The bus leaves at 8:00.\n\nBest regards,\nAdam')
  stays('I am free on Wednesday, not Thursday.',free)
  const prices=letter('| Name | Date | Price |\n| --- | --- | --- |\n| Art Young | 20 December | $1,200 |\n| Ann Lane | 8 July | $12,000 |','Prices')
  stays('Write a new letter to Dawn Street.',prices)
  stays('Please write a letter to Dawn Street',prices)
  stays('It may be June, not May.',letter('Hi May,\n\nThe tickets are here.\n\nLove,\nAdam'))
  stays('תגיד לאבי שהטלפון החדש שלי הוא 0507654321',letter('שלום יעל,\n\nאפשר להשיג אותי בטלפון 050-1234567.\n\nתודה,\nדורון','הודעה'))
  stays('Tell Avi that my new number is 555-0199.',letter('Hi Yael,\n\nYou can reach me at 555-0123.\n\nThank you,\nDoron'))
})
test('another percentage never leaves the old total next to it',()=>{
  const price=letter('Hello,\n\nPainting: $1,700\n\nTotal: $1,700\n\nBest regards,\nIvy','Quote'),first=ask('Give them a 10% discount.',price).doc
  assert.match(first.body,/\$170\b/);assert.match(first.body,/\$1,530\b/)
  for(const message of ['Make it 15%.','Not 10%, 15%.','15%, not 10%.']){
    const body=ask(message,first)?.doc?.body??first.body
    assert.ok(body===first.body||/\$255\b/.test(body)&&/\$1,445\b/.test(body)&&!/\$1,530/.test(body),message+'\n'+body)
  }
  // The sentence that the answer proposes does it.
  assert.match(ask('Make it 15%.',first).content,/“Give them a 15% discount”/)
  const second=ask('Give them a 15% discount',first)?.doc?.body??''
  assert.match(second,/\$255\b/);assert.match(second,/\$1,445\b/);assert.ok(!/\$170\b|\$1,530\b/.test(second),second)
})

const party=letter(`Dear Dana Levi,

The party is on March 3 at 5 Oak Street. It costs $20. Call me at 0501234567 or write to ruth@home.com.

Kind regards,
Ruth Adler`)
const partyHe=letter(`שלום דנה לוי,

המסיבה ב-3 במרץ בשעה 18:00 ברחוב האלון 5. הכניסה 20 ש"ח. אפשר להתקשר ל-0501234567 או לכתוב ל-ruth@home.com.

בברכה,
רות אדלר`)

test('a sentence that says what is not true puts nothing into the document',()=>{
  for(const [message,doc] of [
    ['It is wrong that my phone is 0507654321.',party],['It is wrong that the price is $30.',party],['It is wrong that the party is on March 9.',party],['זה לא נכון שהמחיר הוא 30 ש"ח.',partyHe],['זה לא נכון שהמסיבה ב-9 במרץ.',partyHe],['My phone is not 0507654321.',party],['My phone is no longer 0507654321.',party],
    ['My old phone is 0507654321.',party],['The address is not 12 Garden Street.',party],['The party is no longer at 12 Garden Street.',party],
    ['The date is not March 9.',party],['The price should not be $30.',party],['My email is not noa@home.com.',party],['My name is not Noa Cohen.',party],
    ['The letter is not for Noa Cohen.',party],['The letter is from me to Noa Cohen.',party],
    ['הטלפון שלי הוא לא 0507654321.',partyHe],['הטלפון שלי כבר לא 0507654321.',partyHe],['הטלפון הישן שלי הוא 0507654321.',partyHe],
    ['הכתובת אינה רחוב הגן 12.',partyHe],['הכתובת היא לא רחוב הגן 12.',partyHe],['התאריך הוא לא 9 במרץ.',partyHe],['המחיר לא צריך להיות 30 ש"ח.',partyHe],
    ['המייל שלי הוא לא noa@home.com.',partyHe],['שמי אינו נועה כהן.',partyHe],['שמי כבר לא נועה כהן.',partyHe],['המכתב ממני לנועה כהן.',partyHe]
  ])stays(message,doc)
})

test('what was true before is asked for and not written',()=>{
  for(const [message,doc] of [['My phone was 0507654321.',party],['My phone used to be 0507654321.',party],['The address was 12 Garden Street.',party],['My name was Noa Cohen.',party],
    ['הטלפון שלי היה 0507654321.',partyHe],['הכתובת הייתה רחוב הגן 12.',partyHe],['שמי היה נועה כהן.',partyHe]])stays(message,doc)
})

test('the same sentences with the right value still correct the document',()=>{
  check('My phone is no longer 0501234567, it is 0507654321.',party,['0501234567','0507654321'])
  check('The date is not March 3. It is March 5.',party,['March 3','March 5'])
  check('The price is not $20 but $30.',party,['$20','$30'])
  check('The party was moved to March 5.',party,['March 3','March 5'])
  check('My name is Noa Cohen.',party,['Ruth Adler','Noa Cohen'])
  check('הטלפון שלי הוא לא 0501234567 אלא 0507654321.',partyHe,['0501234567','0507654321'])
  check('התאריך הוא לא 3 במרץ. הוא 5 במרץ.',partyHe,['3 במרץ','5 במרץ'])
  check('המסיבה עברה ל-5 במרץ.',partyHe,['3 במרץ','5 במרץ'])
  check('שמי נועה כהן.',partyHe,['רות אדלר','נועה כהן'])
})

test('a Hebrew street keeps or loses the article with its new name',()=>{
  check('הכתובת רחוב הגן 12, לא רחוב האלון 5',partyHe,['האלון 5','הגן 12'])
  check('המסיבה בזית 7, לא באלון 5',partyHe,['האלון 5','הזית 7'])
  check('המסיבה בהרצל 7, לא באלון 5',partyHe,['האלון 5','הרצל 7'])
  check('המסיבה ברוטשילד 7, לא באלון 5',partyHe,['האלון 5','רוטשילד 7'])
  check('המסיבה בבן יהודה 7, לא באלון 5',partyHe,['האלון 5','בן יהודה 7'])
  // Nobody knows whether this street is "פטל" or "הפטל".
  assert.match(stays('המסיבה בפטל 7, לא באלון 5',partyHe),/"הפטל 7" או "פטל 7"/)
})

test('a name that stands alone is a first name, also when somebody else has it as a family name',()=>{
  const greeting=(name,sender)=>letter(`היי ${name},\n\nתודה על העזרה.\n\nבאהבה,\n${sender}`)
  check('דביר, לא כרמל',greeting('כרמל','נעה כרמל'),['היי כרמל','היי דביר'])
  check('דביר, לא שלום',greeting('שלום','שיר שלום'),['היי שלום','היי דביר'])
  check('שמי הלל אוחנה.',greeting('דנה וחן מור','חן מור'),['\nחן מור','\nהלל אוחנה'])
  check('Grant, not Miles',letter('Hi Miles,\n\nThank you.\n\nLove,\nHolly Miles'),['Hi Miles','Hi Grant'])
  assert.match(stays('Tom, not Jan',letter('Hi Jan van der Berg,\n\nThank you.\n\nLove,\nEve Jan')),/1\. Jan van der Berg\n2\. Eve Jan/)
})

test('a firm, a cat and a grandmother keep their names',()=>{
  const garden=letter('שלום דנה,\n\nהגינה מוכנה. התשלום ללוי גינון.\n\nבברכה,\nדנה לוי')
  check('קוראים לי נועה לוי',garden,['\nדנה לוי','\nנועה לוי'])
  const cat=letter('Dear neighbours,\n\nMilo is grey and very shy.\n\nThank you,\nRuth Adler','Our cat Milo is missing')
  check('My name is Noa Levi.',cat,['Ruth Adler','Noa Levi'])
  for(const [message,doc] of [['My name is Noa Levi.',letter('Dear Ben,\n\nThe soup is in the fridge.\n\nMom')],['שמי נועה לוי.',letter('יוני יקר,\n\nהמרק במקרר.\n\nסבתא שושנה')],
    ['This is Noa Cohen.',party],['זאת נועה כהן.',partyHe]])stays(message,doc)
  check('We are Rainbow Kindergarten, not Little Steps',letter('Dear parents,\n\nWe are closed on Friday.\n\nLittle Steps'),['Little Steps','Rainbow Kindergarten'])
})

test('the reader and the one who signs are two people, also with the same name',()=>{
  const same=letter('Dear Dana,\n\nThank you for the cake.\n\nKind regards,\nDana Levi'),sameHe=letter('שלום דנה לוי,\n\nתודה על העוגה.\n\nבברכה,\nדנה לוי')
  assert.match(check('My name is Noa Cohen.',same,['\nDana Levi','\nNoa Cohen']),/“Dear Dana,” is as before\./)
  check('I am Noa Cohen, not Dana Levi.',same,['\nDana Levi','\nNoa Cohen'])
  check('The letter is from Noa Cohen, not Dana Levi.',same,['\nDana Levi','\nNoa Cohen'])
  assert.match(check('It is for Noa Cohen, not Dana Levi.',same,['Dear Dana','Dear Noa']),/“Dana Levi” under the letter is as before\./)
  check('שמי נועה כהן.',sameHe,['\nדנה לוי','\nנועה כהן'])
  check('המכתב לנועה כהן, לא לדנה לוי',sameHe,['שלום דנה לוי','שלום נועה כהן'])
  for(const [message,doc] of [['Noa Cohen, not Dana Levi',same],['Change Dana Levi to Noa Cohen',same],['נועה כהן, לא דנה לוי',sameHe],['תשנה את דנה לוי לנועה כהן',sameHe],['דביר, לא שלום',letter('היי שלום,\n\nתודה על העזרה.\n\nבאהבה,\nשלום בן דוד')]]){
    const answer=stays(message,doc),next=reply=>correction(reply,doc,false,{request:message,answer,changed:false,before:doc})
    assert.match(answer,/\n1\. .+\n2\. /u)
    const [first,second,both]=['1','2','both'].map(reply=>next(reply).doc.body.split('\n'))
    const lines=doc.body.split('\n'),different=text=>text.flatMap((line,i)=>line===lines[i]?[]:[i])
    assert.deepEqual([different(first),different(second),different(both)],[[0],[lines.length-1],[0,lines.length-1]])
  }
  // The name stands only at one of the two places, and the sentence is about the other one.
  const cake=letter('Dear Dana Levi,\n\nThank you for the cake.\n\nKind regards,\nRuth Adler'),unsigned=letter('Dear Dana Levi,\n\nThank you for the cake.\n\nKind regards,')
  assert.match(stays('My name is Noa Cohen, not Dana Levi.',cake),/only stands in the greeting/)
  assert.match(stays('It is for Noa Cohen, not Ruth Adler.',cake),/only stands under the letter/)
  check('My name is Noa Cohen, not Dana Levi.',unsigned,['Kind regards,','Kind regards,  \nNoa Cohen'])
  // "Dana here" is the one who writes, although the line begins with "Hi".
  const lost=letter('Hi, Dana here. I lost my cat.\n\nThanks,\nDana Levi')
  assert.equal(ask('My name is Noa Levi.',lost).doc.body,lost.body.replaceAll('Dana','Noa'))
  assert.match(check('My name is Noa Levi.',letter('Hello, my name is Dana Levi and I lost my cat.\n\nThanks,\nDana'),['\nDana','\nNoa Levi']),/This still says Dana: “Hello, my name is Dana Levi/)
})

test('a short message is signed once',()=>{
  check('My name is Patricia.',letter('Hi Ben, see you at 5.\nPat'),['\nPat','\nPatricia'])
  // The name stands in the same line as the text, so this is only asked.
  assert.match(stays('My name is Patricia.',letter('Hi Sam, dinner at my place at 7? Bring Alex. Pat')),/“Pat” stands at the end/)
  assert.match(stays('שמי נועה לוי',letter('היי בן,\nניפגש בחמש.\nפזי')),/בסוף כתוב "פזי"/)
  check('My name is Patricia.',letter('Hi Sam, the guests are:\nBen\nDana'),['Dana','Dana\n\nPatricia'])
  check('My name is Noa Levi.',letter('Dear guests,\n\nWill Grant will answer your questions.\n\nKind regards,\nGrant Woods'),['\nGrant Woods','\nNoa Levi'])
  assert.match(stays('הילה במקום שלום',letter('עבדתי עם שלום גבע שש שנים.\n\nבברכה,\nאחמד שלום')),/"אחמד הילה במקום אחמד שלום"/)
})

test('a name that begins like a short word stays whole',()=>{
  const both=letter('היי מאור,\n\nניפגש ב-23 באפריל.\n\nבאהבה,\nאור נגר')
  check('מאיה במקום מאור',both,['היי מאור','היי מאיה'])
  check('תחליף את מאור בנועה',both,['היי מאור','היי נועה'])
  check('זה מדנה, לא מאור',both,['אור נגר','דנה נגר'])
  assert.match(stays('השם של נועה כהן',letter('שלום דנה,\n\nהאולם פנוי ב-4 במאי.')),/כתבו "כן"/)
  assert.match(stays('The name of Noa Cohen',letter('Dear Dana,\n\nThe hall is free on 4 May.')),/write “yes”/)
})

test('a family, a firm and a person with a title are changed with the word that belongs to them',()=>{
  const offerHe=letter('שלום משפחת ברג,\n\nצביעת הסלון: 1,200 ש"ח\n\nהמחיר למשפחת ברג כולל חומרים.','הצעת מחיר למשפחת ברג'),families=result=>[result?.doc?.title,result?.doc?.body]
  const afterHe=[offerHe.title,offerHe.body].map(text=>text.replaceAll('ברג','לוין'))
  for(const message of ['זה למשפחת לוין, לא למשפחת ברג.','משפחת לוין, לא משפחת ברג','זה לא למשפחת ברג, אלא למשפחת לוין','משפחת לוין במקום משפחת ברג','תחליף את משפחת ברג במשפחת לוין','לא למשפחת ברג, למשפחת לוין'])
    assert.deepEqual(families(ask(message,offerHe)),afterHe,message)
  const offer=letter('Dear Berg family,\n\nPainting the living room: $1,200\n\nThe price for the Berg family includes paint.','Offer for the Berg family'),after=[offer.title,offer.body].map(text=>text.replaceAll('Berg','Levin'))
  for(const message of ['It is for the Levin family, not the Berg family.','the Levin family, not the Berg family','Not for the Berg family, for the Levin family','The offer is for the Levin family and not for the Berg family','Replace the Berg family with the Levin family'])
    assert.deepEqual(families(ask(message,offer)),after,message)
  stays('Bring the Levin family, not the Berg family.',offer)
  check('It is for the van Dyk family, not the Berg family.',letter('Dear Berg family,\n\nThe hall is ready.'),['Berg family','Van Dyk family'])
  // The full stop of "Mr." does not end the first half of the sentence.
  const hall=letter('Dear Mr. Berg,\n\nThe hall is ready.\n\nBest,\nRuth Olsen')
  for(const message of ['Not for Mr. Berg, for Mr. Hill.','Not Mr. Berg but Mr. Hill',"It's not Mr. Berg, it's Mr. Hill",'It is for Mr. Hill, not for Mr. Berg.'])check(message,hall,['Mr. Berg','Mr. Hill'])
  check('זה לד"ר כהן, לא לד"ר לוין.',letter('שלום ד"ר לוין,\n\nהאולם מוכן.\n\nבברכה,\nרות אדלר'),['ד"ר לוין','ד"ר כהן'])
  check('הדוד יוסי, לא הדוד משה',letter('היי,\n\nהדוד משה מביא עוגה.\n\nבאהבה,\nרות'),['הדוד משה','הדוד יוסי'])
  // "Noa sings, not Dana" and "Noa Sarah, not Dana" are the same three words.
  stays('נועה שרה, לא דנה',letter('היי,\n\nדנה מביאה עוגה.\n\nבאהבה,\nרות'))
  assert.match(stays('Noa is bringing the cake, not Dana.',letter('Hi all,\n\nDana brings the cake.\n\nLove,\nRuth')),/“Noa instead of Dana”/)
})

test('the greeting שלום is not the first name of the one who signs',()=>{
  const both=letter('שלום ברק לביא,\n\nהאולם מוכן.\n\nבברכה,\nשלום ברק')
  check('אני הלל כץ',both,['בברכה,\nשלום ברק','בברכה,\nהלל כץ'])
  check('זה לנועה כהן, לא לברק לביא',both,['ברק לביא','נועה כהן'])
  check('זה בשביל ליאור קפלן, לא בשביל שלום שלום',letter('שלום שלום שלום,\n\nהאולם מוכן.\n\nבברכה,\nרות אדלר'),['שלום שלום שלום','שלום ליאור קפלן'])
  const same=letter('שלום ברק,\n\nהאולם מוכן.\n\nבברכה,\nשלום ברק')
  check('אני הלל כץ',same,['בברכה,\nשלום ברק','בברכה,\nהלל כץ'])
  assert.match(stays('הלל כץ במקום שלום ברק',same),/שני אנשים/)
  // In a table, in a list, under the letter and in a sentence somebody is called שלום מור.
  for(const body of ['| שם | סכום |\n| --- | --- |\n| מור אברהם | 300 |\n| שלום מור | 321 |','- מור אברהם\n- שלום מור','שלום לכולם,\n\nמור אברהם מביא עוגה. שלום מור מביא מיץ.\n\nתודה,\nרות אדלר','היי מור אברהם,\n\nתודה לך.\n\nשלום מור'])
    for(const message of ['תחליף את מור אברהם בנועה כהן','זה לנועה כהן, לא למור אברהם'])check(message,letter(body),['מור אברהם','נועה כהן'])
  check('תשני את שלום כרמל לנועה כהן בבקשה',letter('שלום כרמל וקנין,\n\nהאולם מוכן.\n\nבברכה,\nשלום כרמל'),['בברכה,\nשלום כרמל','בברכה,\nנועה כהן'])
})

test('a seldom name that is an ordinary word leaves the sea, the sun and the winter',()=>{
  const trip=letter('היי חברים,\n\nהטיול לים יהיה ביום שני. ראינו ים גדול ליד הים. ים לביא תביא עוגה.\n\nתודה,\nרות'),sun=letter('שלום שמש,\n\nיש לנו שמש בגינה כל הבוקר.\n\nתודה,\nרות')
  for(const message of ['נועה, לא ים','קוראים לה נועה, לא ים','תשנה את השם מים לנועה'])assert.match(check(message,trip,['ים לביא','נועה לביא']),/"גם שם"/,message)
  assert.match(check('נועה, לא שמש',sun,['שלום שמש','שלום נועה']),/"גם שם"/)
  const winter=letter('Dear Winter,\n\nWinter was long this year. We spent the winter in the garden.\n\nThanks,\nRuth'),lake=letter('Dear Lake,\n\nThe trip to the lake is on Monday.\n\nThanks,\nRuth')
  for(const message of ['Noa, not Winter','Her name is Noa, not Winter','Change Winter to Noa'])assert.match(check(message,winter,['Dear Winter','Dear Noa']),/^I changed “Winter” to “Noa”.*“there too”/,message)
  assert.match(check('Noa, not Lake',lake,['Dear Lake','Dear Noa']),/^I changed “Lake” to “Noa”/)
  // Behind "with", "of" or a full name it is the person.
  const sky=letter('I recommend Sky Hill. The children love Sky, and I asked Sky to call you.\n\nBest,\nRuth','Letter for Sky Hill')
  assert.equal(ask('Noa, not Sky',sky).doc.body,sky.body.replaceAll('Sky','Noa'))
})

test('a letter without a greeting and a farewell is signed at its end',()=>{
  const praise=letter('I am writing to recommend Dana Levi as a babysitter. She worked for our family for two years.\n\nThank you for reading this. My phone is 0507654321.','Recommendation Letter for Dana Levi')
  for(const message of ['My name is Ruth Stone.',"I'm Ruth Stone.",'Sign it with Ruth Stone.'])check(message,praise,['0507654321.','0507654321.\n\nRuth Stone'])
  check('קוראים לי רות אדלר.',letter('אני ממליץ על דנה לוי בתור בייביסיטר. היא עבדה אצלנו שנתיים.','מכתב המלצה על דנה לוי'),['שנתיים.','שנתיים.\n\nרות אדלר'])
  // The title does not say that it is a letter, but the request for it did.
  const plain=letter('I recommend Dana Levi. She worked for our family for two years.','Dana the Babysitter'),asked=['Write a short letter that recommends Dana Levi as a babysitter.']
  assert.equal(correction('My name is Ruth Stone.',plain,false,undefined,asked)?.doc?.body,plain.body+'\n\nRuth Stone')
  for(const [doc,said] of [[plain,[]],[plain,['Write a letter to the bank about my card.']],[letter('I went to the sea with my dog.','My Summer'),['Write a story about my summer at the sea.']],[letter('I like short letters. Start with a greeting.','How to Write a Letter'),['Give me tips for a letter.']],[letter('- my passport\n- shoes','Packing List for Rome'),['Write a message to Ruth that I pack for Rome.']]]){
    const result=correction('My name is Ruth Stone.',doc,false,undefined,said)
    assert.equal(result.doc,undefined,doc.title)
    assert.match(result.content,/no place for a signature/)
  }
})

test('words in front of a name are no part of the name',()=>{
  const cake=letter('Dear Dana Levi,\n\nThank you for the cake.\n\nKind regards,\nRuth Adler')
  for(const message of ['Update Noa, not Dana Levi.','Fix Noa Cohen, not Dana Levi.','Ask Noa Cohen, not Dana Levi.'])stays(message,cake)
  for(const message of ['Change it to Noa Cohen, not Dana Levi.','Use Noa Cohen, not Dana Levi.','Insert Noa Cohen instead of Dana Levi.','Please change the name to Noa Cohen, not Dana Levi.'])check(message,cake,['Dana Levi','Noa Cohen'])
  const cakeHe=letter('שלום דנה לוי,\n\nתודה על העוגה.\n\nבברכה,\nרות אדלר')
  for(const message of ['למרות דינה, לא דנה','דינה דחוף, לא דנה','תשאל את נועה כהן, לא את דנה לוי'])stays(message,cakeHe)
  check('זוהרית לוי, לא דנה לוי',cakeHe,['דנה לוי','זוהרית לוי'])
  check('נועה כהן במקום דנה לוי',cakeHe,['דנה לוי','נועה כהן'])
})

test('a new letter is no correction of the old one',()=>{
  for(const message of ['Write a new letter to 12 Garden Street.','Write a new letter to Noa Cohen.'])stays(message,party)
  for(const message of ['תכתוב מכתב חדש לרחוב הגן 12.','תכתוב מכתב חדש לנועה כהן.'])stays(message,partyHe)
})
test('a house number shows that the same words are a street',()=>{
  const water=letter('The water will be off on June 3 at 80 Hope Street. Hope Street from the third floor has the key.\n\nBest,\nRuth Olsen')
  assert.match(check('It is for Samuel Rose, not Hope Street.',water,['Hope Street from','Samuel Rose from']),/80 Hope Street/)
  check('80 Rose Lane, not 80 Hope Street',water,['80 Hope Street','80 Rose Lane'])
})
test('what somebody did, is or has is no new name',()=>{
  const cake=letter('Dear friends,\n\nSami brings the cake on Tuesday. Please call Sami before noon.\n\nLove,\nEve')
  for(const message of ['The bus was late, not Sami.','My husband is German, not Sami.','My husband is in hospital, not Sami.','The cake is chocolate, not Sami.','The kids are hungry, not Sami','He was invited instead of Sami.',
    'My husband is coming instead of Sami','I was with my brother, not with Sami.','He is older than me, not Sami.'])stays(message,cake)
  for(const message of ["It's Rami, not Sami.",'It is Rami, not Sami','The baker is Rami, not Sami.','His name is Rami, not Sami.','Rami instead of Sami'])check(message,cake,['Sami brings','Rami brings'],['call Sami','call Rami'])
  check('It is Zuzka, not Sami',cake,['Sami brings','Zuzka brings'],['call Sami','call Zuzka'])
  const cakeHe=letter('שלום לכולם,\n\nסמי מביא את העוגה ביום שלישי. תתקשרו אל סמי לפני הצהריים.\n\nבאהבה,\nחוה')
  for(const message of ['הנהג אשם, לא סמי','בעלי חולה, לא סמי.','אחותי תבוא במקום סמי','אני באה במקום סמי','הלכנו לים במקום סמי','העוגה טעימה, לא סמי','המפתחות כאן, לא אצל סמי','זה בשבילי, לא בשביל סמי','המתנה מאיתנו, לא מסמי'])stays(message,cakeHe)
  for(const message of ['זה רמי, לא סמי','קוראים לו רמי, לא סמי','רמי במקום סמי','האופה הוא רמי, לא סמי'])check(message,cakeHe,['סמי מביא','רמי מביא'],['אל סמי','אל רמי'])
  // The same behind a title, and for the one who signs.
  const roof=letter('שלום מר פרץ,\n\nהגג מוכן.\n\nבברכה,\nחוה')
  for(const message of ['בעלי חולה, לא מר פרץ','אחותי תבוא במקום מר פרץ','אני חולה, לא מר פרץ'])stays(message,roof)
  check('זה למר חדאד, לא למר פרץ',roof,['מר פרץ','מר חדאד'])
  stays('אני חולה, לא דנה',letter('שלום דנה,\n\nהמסיבה ביום שלישי.\n\nבאהבה,\nחוה'))
})

test('a name with a verb behind it is no longer name',()=>{
  const cake=letter('Dear friends,\n\nSami brings the cake on Tuesday. Please call Sami before noon.\n\nLove,\nEve')
  for(const message of ['Mr. Haddad came late, not Sami.','Not Sami, Mr. Haddad came late.','Mr. Haddad lives in Haifa, not Sami.','Noa works at the bank, not Sami.','Mia Levi came late instead of Sami.','The bus was late, but not Sami.'])stays(message,cake)
  check('Mr. Haddad, not Sami',cake,['Sami brings','Mr. Haddad brings'],['call Sami','call Mr. Haddad'])
  const cakeHe=letter('שלום לכולם,\n\nסמי מביא את העוגה ביום שלישי. תתקשרו אל סמי לפני הצהריים.\n\nבאהבה,\nחוה')
  for(const message of ['מר חדאד יאחר, לא סמי','בעלי יאחר במקום סמי','מאיה לוי יאחר במקום סמי','האוטובוס היה אשם במקום סמי','זה לא סמי אשם, זה מר חדאד'])stays(message,cakeHe)
  check('זה לא סמי, זה רמי',cakeHe,['סמי מביא','רמי מביא'],['אל סמי','אל רמי'])
  stays('גברת לוי יאחר, לא תום כהן',letter('שלום לכולם,\n\nתום כהן מביא את העוגה.\n\nבאהבה,\nחוה'))
  // A day, a thing or a place is no name, and "the oldest" says nothing about who the letter is for.
  for(const message of ['The bus was on Monday, not Sami.','The letter came from the bank, not from Sami.','It is late, not Sami.',"It's in London, not Sami.",'Dr. Cohen is the oldest, not Sami.'])stays(message,cake)
  const tomLevi=letter('Dear Dana,\n\nthe owner will call you.\n\nBest regards,\nTom Levi')
  for(const message of ['Dr. Cohen is the oldest, not Tom Levi.','Dr. Cohen is the owner, not Tom Levi.','Dr. Cohen is the owner, not Dana.','Dr. Cohen is the driver, not Tom Levi.','Mrs. Levi is the owner, not Tom Levi.'])stays(message,tomLevi)
  check('Mr. Stern is the owner, not Mr. Haddad.',letter('Dear Dana,\n\nplease ask Mr. Haddad, the owner.\n\nBest,\nTom'),['Mr. Haddad','Mr. Stern'])
  stays('זה איטלקי, לא סמי',cakeHe)
  // The place of a party stands in the letter without "at".
  check('The party is at Oak Park, not Riverside Park.',letter('Dear friends,\n\n**Where:** Riverside Park\n\nLove,\nEve'),['Riverside Park','Oak Park'])
})

test('the name of the teacher, the doctor or the neighbour is replaced with its title',()=>{
  const school=letter('Dear Rose,\n\nthe teacher, Mrs. Levi, knows it. Our doctor is Dr. Cohen. Mr. Haddad, our landlord, will call you. My lawyer Adv. Tan agrees.\n\nLove,\nEve')
  for(const message of ["The teacher's name is Mrs. Stern.",'The teacher is called Mrs. Stern.',"The teacher's last name is Stern.","The teacher's name is Stern."])check(message,school,['Mrs. Levi','Mrs. Stern'])
  for(const message of ["The doctor's name is Dr. Stern.",'Our doctor is called Dr. Stern.',"Our doctor's surname is Stern"])check(message,school,['Dr. Cohen','Dr. Stern'])
  for(const message of ["The landlord's name is Mr. Khoury.",'Our landlord is called Mr. Khoury.',"The landlord's last name is Khoury."])check(message,school,['Mr. Haddad','Mr. Khoury'])
  check("My lawyer's name is Adv. Lim.",school,['Adv. Tan','Adv. Lim'])
  check("Our doctor's name is Dr. Stern.",letter('Dear Rose,\n\nmy doctor Dr. Cohen agrees.\n\nLove,\nEve'),['Dr. Cohen','Dr. Stern'])
  check("The teacher's name is Mrs. Stern.",letter('Dear Rose,\n\nplease ask the teacher (Mrs. Levi) first.\n\nLove,\nEve'),['Mrs. Levi','Mrs. Stern'])
  check('קוראים לשכן מר חורי',letter('שלום ורד,\n\nמר חדאד, השכן שלנו, יתקשר אלייך.\n\nבאהבה,\nחוה'),['מר חדאד','מר חורי'])
  stays('קוראים לעורך הדין דנה כהן',letter('שלום דנה לוי,\n\nאתה עורך הדין הכי טוב.\n\nבאהבה,\nחוה'))
})

test('a letter that speaks about the doctor does not say that its reader is the doctor',()=>{
  for(const [doc,messages] of [[letter('Dear Rose,\n\nthe doctor will call you on Friday. Please thank him.\n\nLove,\nEve'),["The doctor's name is Dan Cohen.",'The doctor is called Dan.',"The doctor's last name is Khoury.","Our doctor's name is Dan Khoury"]],
    [letter('שלום ורד כהן,\n\nדיברתי עם הרופא והוא יבוא ביום שישי.\n\nבאהבה,\nחוה לוי'),['השם של הרופא הוא דן כהן','קוראים לרופא דן כהן','לרופא קוראים דן.','שם המשפחה של הרופא הוא חורי']]])for(const message of messages)stays(message,doc)
  const visit=letter('Dear friends,\n\nTom asked the doctor about it. Rose and the doctor will come on Friday.\n\nLove,\nEve')
  for(const message of ["The doctor's name is Dan Cohen.","The doctor's last name is Khoury."])stays(message,visit)
  // Here the reader is the teacher.
  check("The teacher's name is Noa Cohen.",letter('Dear Dana Levi,\n\nyou are the best teacher. See you on Friday.\n\nLove,\nEve'),['Dana Levi','Noa Cohen'])
  check("The teacher's name is Noa Cohen.",letter('Dear Dana Levi,\n\nthe teacher is the heart of a school.\n\nLove,\nEve','Letter to the Teacher'),['Dana Levi','Noa Cohen'])
  check('קוראים למורה נועה כהן',letter('שלום דנה לוי,\n\nאת עוזרת לכולם.\n\nבאהבה,\nחוה','מכתב תודה למורה'),['דנה לוי','נועה כהן'])
})

test('a short title ends no sentence and is no name',()=>{
  const offer=letter('Dear Adv. Levi,\n\nthe offer is ready.\n\nBest regards,\nTom Levi')
  for(const message of ['It is for Adv. Cohen, not Adv. Levi.','Adv. Cohen, not Adv. Levi'])check(message,offer,['Dear Adv. Levi','Dear Adv. Cohen'])
  check('My name is Eng. Tom Levy.',offer,['regards,\nTom Levi','regards,\nEng. Tom Levy'])
  for(const title of ['Rev.','Sgt.','Capt.'])check(`It is for ${title} Cohen, not ${title} Levi.`,letter(`Dear ${title} Levi,\n\nthe offer is ready.\n\nBest regards,\nTom`),[title+' Levi',title+' Cohen'])
})

test('one pill is no person called Dor',()=>{
  const pills=letter('שלום לכולם,\n\nסבא לוקח כדור אחד ב-8:00 בבוקר.\n\nתודה,\nחוה')
  for(const message of ['סבא לוקח שני כדורים ב-8:00, לא כדור אחד','שני כדורים, לא כדור אחד']){
    const answer=ask(message,pills)
    assert.doesNotMatch((answer?.content??'')+(answer?.doc?.body??''),/(?<![א-ת])דור/u,message)
  }
  stays('סבא לוקח שני כדורים ב-8:00, לא כדור אחד',pills)
  check('שני כדורים, לא כדור אחד',pills,['כדור אחד','שני כדורים'])
})

test('two titles belong to one name',()=>{
  for(const titles of ['Rabbi Dr.','Prof. Dr.','Rev. Dr.']){
    const speech=letter(`Dear friends,\n\n${titles} Levi will speak on Friday.\n\nBest,\nTom`)
    for(const message of [`${titles} Stern, not ${titles} Levi`,`It is for ${titles} Stern, not ${titles} Levi.`,`Change ${titles} Levi to ${titles} Stern`])check(message,speech,[titles+' Levi',titles+' Stern'])
  }
  check('הרב ד"ר כהן, לא הרב ד"ר לוי',letter('שלום הרב ד"ר לוי,\n\nתודה על הביקור.\n\nבברכה,\nתום'),['ד"ר לוי','ד"ר כהן'])
})

test('only the named one of a family or of two people gets the new name',()=>{
  const family=letter('Dear Mia,\n\nSamia Haddad and Karim Haddad help on Friday.\n\nLove,\nEve Haddad')
  for(const message of ["Samia's last name is Nasser.","Karim's last name is James."])stays(message,family)
  check('Samia Nasser instead of Samia Haddad',family,['Samia Haddad','Samia Nasser'])
  check('Not Rose Cohn, Bill Street.',letter('Dear Rose Cohn and Will Rose,\n\nplease bring the cake.\n\nLove,\nEve'),['Rose Cohn','Bill Street'])
  check('It should be Greta Levi instead of Miles Lane.',letter('Dear Rose,\n\nMiles Lane is patient.\n\nBest regards,\nWill Miles'),['Miles Lane','Greta Levi'])
  check('His name is Omer Khalil, not Omar Khalil.',letter('Dear Omar al-Masri,\n\nOmar Khalil brings the keys.\n\nBest,\nEve'),['Omar Khalil','Omer Khalil'])
  const roof=letter('שלום מר אבו עלי,\n\nעלי אבו עלי ומוחמד אבו חוסיין יתקנו את הגג.\n\nבברכה,\nנור')
  for(const message of ['זה לאבו חוסיין, לא לאבו עלי','תחליף את אבו עלי באבו חוסיין','אבו חוסיין במקום אבו עלי'])assert.doesNotMatch(ask(message,roof)?.doc?.body??'',/חוסיין אבו עלי/u,message)
  check('מר אבו חוסיין, לא מר אבו עלי',roof,['מר אבו עלי','מר אבו חוסיין'])
})
