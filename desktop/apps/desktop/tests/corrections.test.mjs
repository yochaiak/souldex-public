import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'
import {documentChange,otherReaders} from '../src/chat/requestWords.ts'

// These requests are answered without a model. Every test compares the whole text,
// because the worst mistake is a change in a place that nobody asked for.
const compiler=await rolldown({platform:'node',input:'corrections',plugins:[{name:'corrections',
  resolveId(id){if(id==='corrections')return process.cwd()+'/src/chat/corrections-test.ts'},
  load(id){if(id.endsWith('corrections-test.ts'))return "export {correction} from './correction';export {discountIn,discountSums,withDiscount} from './discount';export {repetition,stuckAnswer,usable} from './repeats';export {asksNoChange,leavesAsIs,praised} from './noRequest';export {literalCommand} from './literalEdits'"}
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {asksNoChange,correction,discountIn,discountSums,leavesAsIs,literalCommand,praised,withDiscount,repetition,stuckAnswer,usable}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const teacher={title:'Recommendation for Dana Levi',body:`Dear Ms. Stone,

I am happy to recommend Dana Levi, who taught at our school for four years. Dana is patient, and Dana's lessons were always full. The parents trusted Ms. Levi.

Tom Levi, our music teacher, will answer your questions at 555-0171. You can reach me at 555-0142 or at dana.levi@example.com.

Kind regards,
[Your Name]`}
const teacherHe={title:'המלצה על דנה לוי',body:`לכבוד הגברת שטרן,

אני ממליצה על דנה לוי, שלימדה אצלנו ארבע שנים. לדנה יש סבלנות, והשיעורים של דנה תמיד היו מלאים. ההורים סמכו על הגברת לוי.

תום לוי, המורה למוזיקה, ישמח לענות על שאלות בטלפון 03-5550171. אפשר להשיג אותי בטלפון 03-5550142.

בברכה,
[שמך]`}
const notice={title:'Water shut-off',body:`Dear neighbors,

The water will be turned off on Tuesday, May 4, from 9:00 to 13:00 at 21 Oak Street. Please fill a few bottles before 9:00.

Questions? Call Amir at 555-0133.

Thank you,
The house committee`}
const noticeHe={title:'הפסקת מים',body:`דיירים יקרים,

ביום שלישי, 4 במאי, המים יהיו סגורים בין השעות 9:00 ל-13:00 ברחוב האלון 21. מלאו כמה בקבוקים לפני 9:00.

שאלות? התקשרו לאמיר, 03-5550133.

תודה,
ועד הבית`}
const he=text=>/[א-ת]/u.test(text)
const all=(doc,...pairs)=>pairs.reduce((now,[was,next])=>{
  assert.ok((now.title+now.body).includes(was),was)
  return {title:now.title.replaceAll(was,next),body:now.body.replaceAll(was,next)}
},doc)
const ask=(message,doc,earlier)=>correction(message,doc,he(message),earlier)

test('a corrected name changes in all its forms and nowhere else',()=>{
  const noa=all(teacher,['Dana Levi','Noa Cohen'],["Dana's","Noa's"],['Dana is','Noa is'],['Ms. Levi','Ms. Cohen'])
  for(const message of ['It is for Noa Cohen, not Dana Levi.','The letter is about Noa Cohen, not Dana Levi','Sorry, my mistake: it should be Noa Cohen instead of Dana Levi.',
    'Change Dana Levi to Noa Cohen.','Please replace Dana Levi with Noa Cohen everywhere','not Dana Levi but Noa Cohen','Her name is Noa Cohen, not Dana Levi.','Dana Levi is wrong, it should be Noa Cohen.',
    "It isn't for Dana Levi. It's for Noa Cohen."]){
    const result=ask(message,teacher)
    assert.deepEqual(result?.doc,noa,message)
    assert.match(result.content,/^I changed “Dana Levi” to “Noa Cohen” in 5 places.*Nothing else was changed, and the earlier version is saved\. “Tom Levi” is as before\..*dana\.levi@example\.com is as before\.$/su,message)
  }
  const hebrew=all(teacherHe,['על דנה לוי','על נועה כהן'],['לדנה','לנועה'],['של דנה','של נועה'],['הגברת לוי','הגברת כהן'])
  for(const message of ['זה בשביל נועה כהן, לא דנה לוי.','המכתב הוא על נועה כהן ולא על דנה לוי','תחליף את דנה לוי בנועה כהן','תשני את דנה לוי לנועה כהן בבקשה','במקום דנה לוי תכתוב נועה כהן',
    'סליחה, טעות שלי: קוראים לה נועה כהן, לא דנה לוי','לא דנה לוי אלא נועה כהן']){
    const result=ask(message,teacherHe)
    assert.deepEqual(result?.doc,hebrew,message)
    assert.match(result.content,/שום דבר אחר לא השתנה, והגרסה הקודמת שמורה/u,message)
  }
  // Only the first name was wrong, or only the family name.
  assert.deepEqual(ask('Her name is Diana, not Dana.',teacher).doc,all(teacher,['Dana','Diana']))
  assert.deepEqual(ask("Dana Levi's surname is Levy, not Levi.",teacher).doc,all(teacher,['Dana Levi','Dana Levy'],['Ms. Levi','Ms. Levy']))
  assert.deepEqual(ask('It goes to Mr. Brown, not Ms. Stone.',teacher).doc,all(teacher,['Ms. Stone','Mr. Brown']))
  // In a heading every word has a capital letter. The next word can still be a part of the name.
  const heating=title=>({title,body:'Dear Mr. Novak,\n\nthe heating does not work.\n\nKind regards,\nNoa Levi'})
  for(const title of ['Letter to Mr. Novak Regarding Heating Repair','Letter to Mr. Novak Requesting a Repair','Letter to Mr. Novak About the Heating'])
    assert.deepEqual(ask('It is for Mr. Berg, not Mr. Novak.',heating(title)).doc,all(heating(title),['Mr. Novak','Mr. Berg']),title)
  for(const title of ['Letter to Mr. Novak Cohen Regarding Heating','Letter to Mr. Novak Senior']){
    const result=ask('It is for Mr. Berg, not Mr. Novak.',heating(title))
    assert.equal(result.doc.title,title)
    assert.match(result.content,/I left this as it is, because it may mean something else/u)
  }
})

test('a name that is an everyday word or part of another name stays where it means that',()=>{
  // Found with thousands of generated letters: every sentence here was changed once.
  for(const [name,other,sentences] of [
    ['איתי כהן','יוסי ברק','הוא היה איתי בטיול.'],['ישראל כהן','יוסי ברק','מדינת ישראל שלחה הודעה.'],['מור כהן','יוסי ברק','נא לשמור על הניקיון.'],
    ['רון כהן','יוסי ברק','גם שרון לוי ושרון כץ הגיעו.'],['גבי כהן','יוסי ברק','ההודעה היא לגבי הבניין.'],['דינה כהן','יוסי ברק','במדינה הזאת חם.'],
    ['ישי כהן','יוסי ברק','ניפגש ביום שלישי או ביום שישי.'],['חנה כהן','יוסי ברק','הרכב חנה ליד המחנה.'],['שרה כהן','יוסי ברק','היא שרה יפה.'],
    ['אסף כהן','יוסי ברק','הוא אסף את הילדים.'],['מרק כהן','יוסי ברק','מרק הירקות היה טעים.'],['אשר כהן','יוסי ברק','כאשר יש שאלה, אפשר לכתוב.'],
    ['Diego Marsh','Paul Berg','We drove from San Diego to the coast.'],['Eve Marsh','Paul Berg',"The party on New Year's Eve was loud."],
    ['David Marsh','Paul Berg','The King David Hotel is full.'],['Florence Marsh','Paul Berg','We spent a week in Florence.'],
    ['May Marsh','Paul Berg','We are closed in May.'],['Will Marsh','Paul Berg','Will you come on Friday?'],['Hope Marsh','Paul Berg','Hope is the last thing we lose.'],
    ['Paul Marsh','Dan Berg',"The bus stops at St. Paul's Church."],['Dana Friday','Dan Berg','The office is closed on Friday.']
  ]){
    const he_=he(name),doc={title:he_?'מכתב':'Letter',body:(he_?'שלום '+name+',\n\n':'Dear '+name+',\n\n')+sentences+(he_?'\n\nבברכה,\nנועה':'\n\nKind regards,\nNoa')}
    const result=ask(he_?'תחליף את '+name+' ב'+other:'It is for '+other+', not '+name+'.',doc)
    assert.equal(result?.doc?.body,doc.body.replace(name,other),name+': '+result?.content)
  }
  // Two people share a name. The places of the other one stay, and doubtful ones are listed.
  const two={title:'Letter',body:'Dear Dana Levi,\n\nTom Levi will call you. The Levi family lives next door. Thank you, Dana.\n\nNoa'}
  const result=ask('It is for Maya Green, not Dana Levi.',two)
  assert.equal(result.doc.body,two.body.replace('Dana Levi','Maya Green').replace('you, Dana','you, Maya'))
  assert.match(result.content,/“Tom Levi” is as before\. I left this as it is, because it may mean something else: “The Levi family lives next door\.”\. Write “there too”/u)
  const more=ask('there too',result.doc,{request:'It is for Maya Green, not Dana Levi.',answer:result.content,changed:true,before:two})
  assert.equal(more.doc.body,result.doc.body.replace('The Levi family','The Green family'))
})

test('a corrected fact changes one place in the form that the document has',()=>{
  for(const [message,doc,...pairs] of [
    ['My new phone is 0507654321.',teacher,['555-0142','0507654321']],
    ['My number is 555-0143, not 555-0142.',teacher,['555-0142','555-0143']],
    ['The date is May 5, not May 4.',notice,['May 4','May 5']],
    ['It is on Wednesday, not on Tuesday.',notice,['Tuesday','Wednesday']],
    ['It ends at 14:00, not at 13:00.',notice,['13:00','14:00']],
    ['Change 13:00 to 2 pm',notice,['13:00','14:00']],
    ['The address is 12 Oak Street, not 21 Oak Street.',notice,['21 Oak Street','12 Oak Street']],
    ['He is called Omar, not Amir.',notice,['Amir','Omar']],
    ['המספר החדש שלי הוא 050-7654321',teacherHe,['03-5550142','050-7654321']],
    ['זה ב-5 במאי, לא ב-4 במאי.',noticeHe,['4 במאי','5 במאי']],
    ['זה ביום רביעי, לא ביום שלישי',noticeHe,['יום שלישי','יום רביעי']],
    ['זה נגמר ב-14:00, לא ב-13:00',noticeHe,['13:00','14:00']],
    ['הכתובת היא האלון 12, לא האלון 21',noticeHe,['האלון 21','האלון 12']]
  ]){
    const result=ask(message,doc)
    assert.deepEqual(result?.doc,all(doc,...pairs),message)
    assert.match(result.content,/Nothing else was changed|שום דבר אחר לא השתנה/u,message)
  }
})

test('a time keeps the form of the document, with am and pm too',()=>{
  // Found by reading: "8:00undefined" stood in the letter. No earlier test had a document with "pm".
  const at=(time,...rest)=>({title:'Choir',body:`Dear all,\n\nwe meet at ${time} in the hall.${rest.join('')}\n\nIris`})
  for(const [before,message,after] of [
    ['7:30 pm','It is at 8 pm, not at 7:30 pm.','8:00 pm'],['7:30 PM','Change the time to 8 pm.','8:00 PM'],['7:30pm','8:15 PM instead of 7:30 PM','8:15pm'],['7:30 p.m.','The time is 8:15','8:15 p.m.'],
    ['7 pm','Change 7 pm to 11 am','11 am'],['7pm','It starts at 8, not 7.','8pm'],['7 PM','Change the time to 20:30','8:30 PM'],['9 a.m.','Change the time to 10 AM','10 a.m.'],['9 am','It is at 12:00, not at 9:00.','12 pm'],
    ['7.30pm','It is 8pm, not 7.30pm','8.00pm'],['7.10 pm','It is 7.20 pm, not 7.10 pm','7.20 pm'],['7:30 pm','At 7:00, not at 19:30','7:00 am'],['7:30 pm','Change the time to 07:00','7:00 am'],['7:30 pm','Change the time to 7:00','7:00 pm'],
    ['19:30','It is at 8 pm, not at 7:30 pm.','20:00'],['5-7pm','It is until 8 pm, not 7 pm','5-8pm'],['7:30-9:00 pm','8 pm, not 7:30 pm','8:00-9:00 pm'],['7:30-9:00 pm','9:30, not 9:00','7:30-9:30 pm'],['9am-5pm','10am, not 9am','10am-5pm'],
  ]){
    const doc=at(before),result=ask(message,doc)
    assert.equal(result?.doc?.body,doc.body.replace(before,after),before+' | '+message+' | '+result?.content)
  }
  // At the end of a sentence the point stays, and a question names the time as it will stand there.
  const end={title:'Choir',body:'We meet at 7 pm. Bring a chair.'}
  assert.equal(ask('8 pm, not 7 pm',end).doc.body,'We meet at 8 pm. Bring a chair.')
  assert.match(ask('It starts at 8 pm.',at('7:30 pm')).content,/If “7:30 pm” should become “8:00 pm”, write “yes”\./u)
})

test('a part of a longer number is no number',()=>{
  for(const [body,message] of [['The parcel weighs 1,200kg.','It is 2, not 1.'],['The flat costs $85k.','It is $90, not $85'],['Please install version 3.2.1.','It is 3.4, not 3.2'],['Come at 7.30pm.','8, not 7'],['The ticket costs 12,50 €.','It is 14, not 12.'],['המשקל הוא 1,200 ק"ג.','זה 2, לא 1']])
    assert.equal(ask(message,{title:'Note',body})?.doc,undefined,body)
  // Nobody is told that something is missing when it stands there in another way.
  const mixed={title:'Choir',body:'We meet on 7.10. at 7.10 pm.'}
  assert.match(ask('8.10., not 7.10.',mixed).content,/I am not sure that this place means “7\.10”: “We meet on 7\.10\.” If it should change/u)
  assert.equal(ask('It is 7.20 pm, not 7.10 pm',mixed).doc.body,'We meet on 7.10. at 7.20 pm.')
  for(const [body,message,after] of [
    ['The parcel weighs 1,200kg.','1,500 kg, not 1,200 kg','The parcel weighs 1,500kg.'],['Take 5ml twice a day for 5 days.','10 ml, not 5 ml','Take 10ml twice a day for 5 days.'],['We have sizes 36,38,40.','37, not 36','We have sizes 37,38,40.'],
    ['Call me at 212.555.0142.','My new phone is 2125550177','Call me at 212.555.0177.'],['Call me at 212.555.0142.','212-555-0177 instead of 212-555-0142','Call me at 212-555-0177.'],
  ])assert.equal(ask(message,{title:'Note',body})?.doc?.body,after,message)
})

test('nothing changes when the place is missing or not clear, and the proposed words work',()=>{
  for(const [message,doc,reason,...follow] of [
    ['It is for Noa Cohen, not Rina Katz.',teacher,/“Rina Katz” is not in the document/u],
    ['זה בשביל נועה כהן, לא רינה כץ.',teacherHe,/"רינה כץ" לא מופיע במסמך/u],
    // Two people are called Levi.
    ['The surname is Levy, not Levi.',teacher,/more than one person/u,'Dana Levy instead of Dana Levi'],
    // The time stands twice, and nothing says which one is meant.
    ['It is 10:00, not 9:00.',notice,/9:00/u,'both'],
    ['My new address is 5 Hill Road',teacher,/no address in the document/u],
    ['The meeting is on June 3, not on June 1.',notice,/It has this date: May 4|“June 1” is not in the document/u]
  ]){
    const result=ask(message,doc)
    assert.equal(result?.doc,undefined,message)
    assert.match(result?.content??'',/^(?:I did not change anything|לא שיניתי כלום)/u,message)
    assert.match(result.content,reason,message)
    for(const next of follow)assert.ok(ask(next,doc,{request:message,answer:result.content,changed:false})?.doc,message+' '+next)
  }
})

test('the new value alone is enough when only one place can be meant',()=>{
  const noa=all(teacher,['Dana Levi','Noa Cohen'],["Dana's","Noa's"],['Dana is','Noa is'],['Ms. Levi','Ms. Cohen']),hebrew=all(teacherHe,['על דנה לוי','על נועה כהן'],['לדנה','לנועה'],['של דנה','של נועה'],['הגברת לוי','הגברת כהן'])
  for(const [message,doc,expected] of [
    ['Change the name to Noa Cohen.',teacher,noa],['Her name is Noa Cohen',teacher,noa],['תשנה את השם לנועה כהן',teacherHe,hebrew],['השם שלה הוא נועה כהן',teacherHe,hebrew],
    ['Change the name to Will Rich',teacher,all(teacher,['Dana Levi','Will Rich'],["Dana's","Will's"],['Dana is','Will is'],['Ms. Levi','Ms. Rich'])],
    ['תשנה את דנה לוי ללי ברק בבקשה',teacherHe,all(teacherHe,['על דנה לוי','על לי ברק'],['לדנה','ללי'],['של דנה','של לי'],['הגברת לוי','הגברת ברק'])],
    ['Replace [Your Name] with Ruth Stern',teacher,all(teacher,['[Your Name]','Ruth Stern'])],['Put my name at the bottom: Ruth Stern',teacher,all(teacher,['[Your Name]','Ruth Stern'])],
    ['The email should be noa@example.com',teacher,all(teacher,['dana.levi@example.com','noa@example.com'])],['The new phone number is 555-0199',notice,all(notice,['555-0133','555-0199'])],
    ['Change the date to May 5',notice,all(notice,['May 4','May 5'])],['Swap the 4 for a 6',notice,all(notice,['May 4','May 6'])],['Make it Wednesday',notice,all(notice,['Tuesday','Wednesday'])],
    ['תשנה את התאריך ל-5 במאי',noticeHe,all(noticeHe,['4 במאי','5 במאי'])],['הטלפון החדש הוא 03-5550199',noticeHe,all(noticeHe,['03-5550133','03-5550199'])],
    // "ברחוב רחוב האלון" was written once.
    ['הכתובת היא רחוב האלון 25',noticeHe,all(noticeHe,['האלון 21','האלון 25'])],['הכתובת החדשה היא שדרות הרצל 5',noticeHe,all(noticeHe,['רחוב האלון 21','שדרות הרצל 5'])]
  ])assert.deepEqual(ask(message,doc)?.doc,expected,message)
  assert.match(ask('Swap the 4 for a 6',notice).content,/check the weekday next to it \(Tuesday\)/u)
})

test('several places give a list, and a number, a name of the list or yes chooses',()=>{
  const list=/because I cannot tell which place you mean:\n+1\. “Dana Levi”.*\n2\. “Ms\. Stone”.*\n3\. “Tom Levi”.*\n4\. “\[Your Name\]”/u,first=ask('make it noa cohen',teacher)
  assert.equal(first.doc,undefined)
  assert.match(first.content,list)
  for(const [reply,expected] of [['3',all(teacher,['Tom Levi','Noa Cohen'])],['Tom Levi',all(teacher,['Tom Levi','Noa Cohen'])],['the last one',all(teacher,['[Your Name]','Noa Cohen'])],['[Your Name]',all(teacher,['[Your Name]','Noa Cohen'])]])
    assert.deepEqual(ask(reply,teacher,{request:'make it noa cohen',answer:first.content,changed:false})?.doc,expected,reply)
  assert.equal(ask('5',teacher,{request:'make it noa cohen',answer:first.content,changed:false})?.doc,undefined)
  // One place, but the words do not say that it should change.
  const day=ask('זה ביום רביעי',noticeHe)
  assert.equal(day.doc,undefined)
  assert.match(day.content,/אם צריך לשנות את "יום שלישי" ל"יום רביעי", כתבו "כן"/u)
  assert.deepEqual(ask('כן',noticeHe,{request:'זה ביום רביעי',answer:day.content,changed:false})?.doc,all(noticeHe,['יום שלישי','יום רביעי']))
  assert.equal(ask('לא',noticeHe,{request:'זה ביום רביעי',answer:day.content,changed:false})?.doc,undefined)
  // The first part is done, and the reply is about the second one.
  const both=ask('Change the date to May 5 and the time to 10:00',notice)
  assert.deepEqual(both.doc,all(notice,['May 4','May 5']))
  assert.match(both.content,/One thing is still open/u)
  assert.deepEqual(ask('2',both.doc,{request:'Change the date to May 5 and the time to 10:00',answer:both.content,changed:true,before:notice})?.doc,all(both.doc,['13:00','10:00']))
  // "There too" goes on after a number of the list.
  const shir={title:'המלצה',body:'אני ממליצה על שיר לוי. שיר סבלנית. ההורים ביקשו את השיעורים של שיר בכל שנה.\n\nתום ברק יענה על שאלות.'},names=ask('תכתבי נועה כהן',shir)
  assert.match(names.content,/1\. "שיר לוי".*\n2\. "תום ברק"/u)
  const one=ask('1',shir,{request:'תכתבי נועה כהן',answer:names.content,changed:false})
  assert.equal(one.doc.body,shir.body.replace('שיר לוי. שיר','נועה כהן. נועה'))
  assert.equal(ask('גם שם',one.doc,{request:'1',answer:one.content,changed:true,before:shir})?.doc.body,shir.body.replace('שיר לוי','נועה כהן').replaceAll('שיר ','נועה '))
})

test('a name that no list knows leads to a question and never to another person',()=>{
  const letter={title:'Recommendation',body:'Dear Oluwaseun,\n\nI recommend Xandra Levi for the Summer Party in New York. Tom Barak will answer your questions.\n\nKind regards,\nRuth'}
  const asked=ask('make it Noa Cohen',letter)
  assert.equal(asked.doc,undefined)
  assert.match(asked.content,/1\. “Oluwaseun”.*\n2\. “Xandra Levi”.*\n3\. “Tom Barak”.*\n4\. “Ruth”\n+Write the number/u)
  assert.deepEqual(ask('2',letter,{request:'make it Noa Cohen',answer:asked.content,changed:false})?.doc,all(letter,['Xandra Levi','Noa Cohen']))
  // Alone it needs a yes.
  const single={title:'',body:'I recommend Xandra Levi. She is patient.'},question=ask('Change the name to Noa Cohen',single)
  assert.equal(question.doc,undefined)
  assert.match(question.content,/If “Xandra Levi” should become “Noa Cohen”, write “yes”/u)
  const hebrew={title:'',body:'שלום אלמז,\n\nתום ברק יענה על שאלות.'}
  assert.match(ask('תשנה את השם לנועה כהן',hebrew).content,/1\. "אלמז".*\n2\. "תום ברק"/u)
  // Somebody who is only mentioned can be meant as well, so the one who signs is not replaced at once.
  assert.equal(ask('make it Noa Cohen',{title:'Thank You',body:'Ask Ngawang for the key.\n\nKind regards,\nMichael Stone'})?.doc,undefined)
  assert.equal(ask('השם צריך להיות דניאל גרין',{title:'תודה',body:'עומר טספאי יענה על שאלות.\n\nתודה,\nשיר'})?.doc,undefined)
})

test('the only date, amount or number of a letter is not always the one that is meant',()=>{
  const party={title:'Notice',body:'Dear all,\n\nThe party is on May 4. The cleaning costs $1,400. The office number is 555-0133.\n\nKind regards,\nRuth'},he={title:'הודעה',body:'שלום לכולם,\n\nהמסיבה תתקיים ב-4 במאי. הניקיון עולה 1,400 ש"ח. מספר הטלפון של המשרד הוא 03-5550133.\n\nבברכה,\nרות'}
  for(const [message,doc,was,now,yes] of [['the deadline is May 9',party,'May 4','May 9','yes'],['the rent is $1,500',party,'$1,400','$1,500','yes'],['my number is 555-0188',party,'555-0133','555-0188','yes'],['המועד האחרון הוא 9 במאי',he,'4 במאי','9 במאי','כן'],['שכר הדירה הוא 1,500 ש"ח',he,'1,400','1,500','כן']]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message)
    assert.match(asked.content,/write “yes”|כתבו "כן"/u,message)
    assert.deepEqual(ask(yes,doc,{request:message,answer:asked.content,changed:false})?.doc,all(doc,[was,now]),message)
  }
  assert.equal(ask('המספר שלי הוא 050-7654321',he)?.doc,undefined)
  // Among several numbers mine is the one behind "call me".
  const two={title:'',body:'The office answers at 555-0150. Please call me at 555-0133.'}
  assert.deepEqual(ask('my number is 555-0188',two)?.doc,all(two,['555-0133','555-0188']))
  // "The party is on May 9" may only be news. One "yes" is enough.
  const news=ask('the party is on May 9',party)
  assert.match(news.content,/If “May 4” should become “May 9”, write “yes”/u)
  assert.deepEqual(ask('the date is May 9',party)?.doc,all(party,['May 4','May 9']))
})

test('a new name changes one person only when nobody else can be meant',()=>{
  const letter={title:'Recommendation for Dana Levi',body:'Dear Ruth,\n\nI recommend Dana Levi. Dana is patient.\n\nKind regards,\nTom Barak'},he={title:'המלצה על דנה לוי',body:'רות היקרה,\n\nאני ממליצה על דנה לוי. דנה סבלנית.\n\nבברכה,\nתום ברק'}
  assert.deepEqual(ask('change the name to Noa Cohen',letter)?.doc,all(letter,['Dana Levi','Noa Cohen'],['Dana','Noa']))
  assert.deepEqual(ask('תשנה את השם לנועה כהן',he)?.doc,all(he,['דנה לוי','נועה כהן'],['דנה','נועה']))
  for(const [message,doc,rows] of [
    ['change the name to Noa Cohen',{title:'Letter',body:letter.body},3],['תשנה את השם לנועה כהן',{title:'מכתב',body:he.body},3],
    ['change the name to Noa Cohen',{title:'',body:'Dear Mr. Stone,\n\nyour order is ready.\n\nKind regards,\nDana Levi'},2],
    ['תתקן את השם לנועה כהן',{title:'המלצה על יתאיר טספאי',body:'שלום לכולם,\n\nיתאיר מצטרפת לצוות במאי.\n\nתודה,\nמיכאל'},2],
    ['תשנה את השם לנועה כהן',{title:'',body:'אורן וענת היקרים,\n\nתודה רבה על הארוחה.'},2],
  ]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message+' | '+doc.body)
    assert.equal(asked.content.match(/^\d\. /gmu)?.length,rows,asked.content)
  }
  // The name of the person who signs is not "her name", and "Zuzka" may be the one who is meant.
  for(const [message,body] of [['her name is Noa Cohen','Hello all,\n\nthe flowers were lovely.\n\nKind regards,\nRuth Rosen'],['change the name to Noa Cohen','Hello all,\n\nZuzka took good care of my mother.\n\nKind regards,\nRuth Rosen'],['תשנה את השם לנועה כהן','שלום לכולם,\n\nפגשנו את אלמז בגן.\n\nבברכה,\nרות רוזן']]){
    const asked=ask(message,{title:'',body})
    assert.equal(asked?.doc,undefined,message)
    assert.match(asked.content,/write “yes”|כתבו "כן"/u,message)
  }
})

test('cities, food, animals and half names are nobody',()=>{
  for(const [message,body] of [['Change the name to Noa Cohen','The office in San Francisco is closed on Friday.'],['Change the name to Noa Cohen','- 100 ml Olive Oil\n- 2 eggs'],['Change the name to Noa Cohen','The course starts on Jan 13 in Paris.'],['תשנה את השם לנועה כהן','הווטרינר מטפל בבעלי חיים קטנים.'],['תשנה את השם לנועה כהן','ניסיוני הרב במשרת המזכירה יעזור לכם.']])
    assert.equal(ask(message,{title:'',body})?.doc,undefined,body)
  // "מיכל בן דוד" is one name. With "מולוגטה" in front Almog is a family name.
  assert.equal(ask('תשנה את השם לנועה כהן',{title:'',body:'שמי מיכל בן דוד.\n\nבברכה,\nמיכל בן דוד'})?.doc?.body,'שמי נועה כהן.\n\nבברכה,\nנועה כהן')
  assert.match(ask('תשנה את השם לנועה כהן',{title:'',body:'שמי מולוגטה אלמוג, ואני אמא לשניים.\n\nבברכה,\nמולוגטה אלמוג'}).content,/אם צריך לשנות את "מולוגטה אלמוג" ל"נועה כהן"/u)
  assert.equal(ask('תשנה את השם לנועה כהן',{title:'',body:'שלום טל,\n\nהחוג מתחיל ביום שני.'})?.doc?.body.includes('שלום נועה כהן,'),true)
  assert.equal(ask('זו גברת כהן, לא גברת לוי',{title:'',body:'נעזור לגברת לוי עם הקניות. גברת לוי ביקשה.'})?.doc?.body,'נעזור לגברת כהן עם הקניות. גברת כהן ביקשה.')
  assert.equal(ask('It is Noa, not Lucy',{title:'',body:'To Kevin and Lucy—may your life be full. And to Lucy—thank you.'})?.doc?.body,'To Kevin and Noa—may your life be full. And to Noa—thank you.')
})

test('a new value has no words that do not belong to it',()=>{
  const chess={title:'Chess Evening',body:'Hello everyone,\n\n- **When:** October 14, at 19:00\n- **Where:** 7 River Road, second floor\n- **Fee:** $12, tea included\n\nThe offer is valid until July 31. Please call 555-0124.\n\nBest wishes,'}
  const he={title:'ערב שחמט',body:'שלום לכולם,\n\n- **מתי:** 14 באוקטובר, בשעה 19:00\n- **איפה:** רחוב הנחל 7, קומה שנייה\n\nההצעה בתוקף עד 31 ביולי. אפשר להתקשר: 03-5550124.\n\nבברכה,'}
  for(const message of ['The address is now 12 Garden Street.',"It's 12 Garden Street now, not 7 River Road",'Just swap River Road for 12 Garden Street.','change the address to 12 garden street','new place is 12 Garden Street','Make sure you change the address to 12 Garden Street'])
    assert.deepEqual(ask(message,chess)?.doc,all(chess,['7 River Road','12 Garden Street']),message)
  for(const message of ['הכתובת עכשיו רחוב הגן 12','תחליף את רחוב הנחל 7 ברחוב הגן 12','תשנה את הכתובת לרחוב הגן 12','זה כבר לא רחוב הנחל 7, זה רחוב הגן 12'])
    assert.deepEqual(ask(message,he)?.doc,all(he,['רחוב הנחל 7','רחוב הגן 12']),message)
  // An address alone does not say what should happen.
  for(const [message,doc,now] of [['12 Garden Street',chess,'12 Garden Street'],['רחוב הגן 12',he,'רחוב הגן 12']]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message)
    assert.ok(asked.content.includes(now),asked.content)
    assert.ok(ask(message===now&&doc===he?'כן':'yes',doc,{request:message,answer:asked.content,changed:false})?.doc.body.includes(now))
  }
  assert.deepEqual(ask('The offer is valid until August 15',chess)?.doc,all(chess,['July 31','August 15']))
  assert.deepEqual(ask('ההצעה בתוקף עד 15 באוגוסט',he)?.doc,all(he,['31 ביולי','15 באוגוסט']))
  assert.deepEqual(ask('The phone is 555-0187, not the one that is written there',chess)?.doc,all(chess,['555-0124','555-0187']))
  assert.deepEqual(ask('המספר שכתוב שם לא נכון, זה 03-5550187',he)?.doc,all(he,['03-5550124','03-5550187']))
  // "Joins" is no family name.
  const team={title:'Welcome, Michael Rosen!',body:'Please welcome Michael Rosen. Michael knows every screw.'},teamHe={title:'ברוך הבא, מיכאל רוזן!',body:'קבלו את מיכאל רוזן. מיכאל מכיר כל בורג.'}
  for(const [message,doc] of [['Daniel joins, not Michael',team],['דניאל באה, לא מיכאל',teamHe]]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message)
    assert.match(asked.content,/Replace "Michael" with "Daniel"|תחליף את "מיכאל" ב"דניאל"/u,message)
    assert.doesNotMatch(asked.content,/joins|באה/iu)
  }
  assert.deepEqual(ask('Change the first name to Daniel',team)?.doc,all(team,['Michael','Daniel']))
  assert.deepEqual(ask('תשנה את השם הפרטי לדניאל',teamHe)?.doc,all(teamHe,['מיכאל','דניאל']))
  assert.deepEqual(ask('change the last name to Klein',team)?.doc,all(team,['Rosen','Klein']))
  for(const message of ["Add 'Amir Haddad' to the very bottom",'Put my name Amir Haddad under best wishes.','Signature should be Amir Haddad','Please include the name Amir Haddad.','my name is amir haddad'])
    assert.deepEqual(ask(message,chess)?.doc,{...chess,body:chess.body+'  \nAmir Haddad'},message)
  for(const message of ['תוסיף את השם שלי, אמיר חדד, בסוף','תחת הברכה תוסיף שם שלי: אמיר חדד'])assert.deepEqual(ask(message,he)?.doc,{...he,body:he.body+'  \nאמיר חדד'},message)
  assert.equal(ask('Amir Haddad thanks you',chess)?.doc,undefined)
  assert.equal(ask('תוסיף את השם שלי לסיום המכתב',he)?.doc,undefined)
  assert.equal(ask('תשנו את הכתובת לrחוב הגן 12',he),undefined)
})
test('one value that fits only loosely leads to a question',()=>{
  const bill={title:'Complaint about My Phone Bill',body:'You charged $64.90, but I pay less every month. The invoice number is 88213.'},billHe={title:'תלונה על חשבון הטלפון',body:'חייבתם אותי ב-189 ש"ח, אבל אני משלמת פחות. מספר החשבונית הוא 88213.'}
  const plan={title:'New Opening Hours',body:'We will talk about the new plan on Thursday. Write to omer@bakery.example.'}
  for(const [message,doc,was,now,yes] of [['Change it to 88231',bill,'88213','88231','yes'],['תשנה את זה ל-88231',billHe,'88213','88231','כן'],['המחיר הוא 150 ש"ח',billHe,'189 ש"ח','150 ש"ח','כן'],
    ['Meeting should be on Tuesday',plan,'Thursday','Tuesday','yes'],["Update my friend's e-mail to dina@example.com",plan,'omer@bakery.example','dina@example.com','yes']]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message)
    assert.match(asked.content,/write “yes”|כתבו "כן"/u,message)
    assert.deepEqual(ask(yes,doc,{request:message,answer:asked.content,changed:false})?.doc,all(doc,[was,now]),message)
  }
  assert.deepEqual(ask('Please edit the bill number to be 88231',bill)?.doc,all(bill,['88213','88231']))
  const same=ask('Keep the time on Thursday',plan)
  assert.equal(same?.doc,undefined)
  // "Keep it at …" next to that value changes nothing and says so.
  assert.match(ask('Keep the bill at $64.90',bill)?.content??'',/already says “\$64\.90”/u)
  // The words of something new stay with the model.
  for(const message of ['Make a poster for Tuesday','Add a tea break on Tuesday','Remind me on Tuesday'])assert.equal(ask(message,plan),undefined,message)
})
const absence={title:'Absence of Liam Carter',body:`Dear Ms. Donovan,

my son Liam Carter could not come to school from March 3 to March 5. The doctor says that he may come back on Monday.

Liam asks which exercises he has to do. He would like to write the math test on March 12.

Kind regards,

Helen Carter`}
const absenceHe={title:'היעדרות של איתי כרמי',body:`לגברת דורון שלום,

הבן שלי איתי כרמי לא היה בבית הספר מ-3 במרץ עד 5 במרץ. הרופאה אומרת שהוא יכול לחזור ביום שני.

איתי שואל אילו תרגילים הוא צריך להשלים. הוא רוצה להיבחן במתמטיקה ב-12 במרץ.

בברכה,

הילה כרמי`}
const cat={title:'Our Cat Milo Is Missing',body:`Dear neighbours,

Our cat Milo has been missing since Sunday evening. He is shy, but he comes when he hears his name.

Milo was last seen on Maple Street, near the playground.

- **Reward:** $100
- **Phone:** 555-0193, day and night

Sarah Quinn`}
const catHe={title:'החתולה שלנו פיצי נעלמה',body:`שכנים יקרים,

החתולה שלנו פיצי נעלמה ביום ראשון בערב. היא ביישנית, אבל באה כשקוראים לה בשם.

פיצי נראתה לאחרונה ברחוב הדקל, ליד גן השעשועים.

- **פרס למוצא:** 300 ש"ח
- **טלפון:** 052-5550193, בכל שעה

שירה קדם`}

const plan={title:'Our Wedding',body:`Dear family and friends,

Julia Brandt and Samuel Ortiz invite you to celebrate with them on June 21.

- **15:00:** Ceremony in the Old Mill
- **18:30:** Dinner in the garden`}
const planHe={title:'החתונה שלנו',body:`משפחה וחברים יקרים,

יוליה ברנד וסמי אוחיון מזמינים אתכם לחגוג איתם ב-21 ביוני.

- **17:00:** חופה בטחנה הישנה
- **19:30:** ארוחת ערב בגינה`}

test('of two names in one sentence the right one is the new one',()=>{
  // Both names stand in this text, so a reading the wrong way round would change the other person.
  const both={title:absence.title,body:absence.body+'\n\nCopy to Ms. Dunn'},dunn={title:absence.title,body:both.body.replace('Dear Ms. Donovan','Dear Ms. Dunn')}
  for(const message of ['Make sure it says Ms. Dunn instead of Ms. Donovan.','Please make sure the letter says Ms. Dunn instead of Ms. Donovan','It says Ms. Donovan instead of Ms. Dunn.','You wrote Ms. Donovan instead of Ms. Dunn.'])
    assert.deepEqual(ask(message,both)?.doc,dunn,message)
  const bothHe={title:absenceHe.title,body:absenceHe.body+'\n\nהעתק: גברת דגן'},dagan={title:absenceHe.title,body:bothHe.body.replace('לגברת דורון','לגברת דגן')}
  for(const message of ['כתבת גברת דורון במקום גברת דגן.','תוודא שכתוב גברת דגן במקום גברת דורון','נראה לי שכתבת גברת דורון במקום גברת דגן'])
    assert.deepEqual(ask(message,bothHe)?.doc,dagan,message)
  // "כתוב" can be "it says" and "write". With both names in the text nobody can tell.
  assert.equal(ask('כתוב גברת דגן במקום גברת דורון',bothHe)?.doc,undefined)
  assert.deepEqual(ask('כתוב גברת דגן במקום גברת דורון',absenceHe).doc,all(absenceHe,['לגברת דורון','לגברת דגן']))
  assert.deepEqual(ask('make sure it says Cedar Street instead of Maple',cat).doc,all(cat,['Maple Street','Cedar Street']))
  assert.deepEqual(ask('רחוב הזית במקום הדקל',catHe).doc,all(catHe,['רחוב הדקל','רחוב הזית']))
  assert.deepEqual(ask('forget Maple, make it Cedar',cat).doc,all(cat,['Maple Street','Cedar Street']))
  assert.deepEqual(ask('שכחי את ה-300 זה צריך להיות 400',catHe).doc,all(catHe,['300 ש"ח','400 ש"ח']))
})

test('a title or an almost equal name says who is meant',()=>{
  const dunn=all(absence,['Ms. Donovan','Ms. Dunn'])
  for(const message of ['Please update the name to Ms. Dunn.','change name to ms dunn now','could u change donovan to ms dunn?','Change the name to Ms Dunn lol','The teacher is actually called Ms. Dunn.',"Update the recipient's name to Ms. Dunn."])
    assert.deepEqual(ask(message,absence)?.doc,dunn,message)
  const dagan=all(absenceHe,['גברת דורון','גברת דגן'])
  for(const message of ['תשני את דורון לגברת דגן.','תשני את השם לגברת דגן','תיקני את דורון לדגן'])assert.deepEqual(ask(message,absenceHe)?.doc,dagan,message)
  // A man instead of a woman is a question, and so is a title when nobody or more than one person has one.
  assert.match(ask('Change the name to Mr. Dunn.',absence).content,/^I did not change anything, because I am not sure what is meant\. The document says “Dear Ms\. Donovan,”/u)
  const two={title:absence.title,body:absence.body+'\n\nCopy to Dr. Stern'}
  assert.match(ask('Change the name to Ms. Dunn.',two).content,/1\. “Ms\. Donovan”.*2\. “Dr\. Stern”/su)
  // The mother is meant and not her son, who has the same family name.
  for(const message of ['Fix the name to Ellen Carter please','Can you change \'Helen\' to \'Ellen\'?',"Change Helen's name to Ellen"])assert.deepEqual(ask(message,absence)?.doc,all(absence,['Helen Carter','Ellen Carter']),message)
  assert.deepEqual(ask('תשנה את השם להלה כרמי',absenceHe).doc,all(absenceHe,['הילה כרמי','הלה כרמי']))
  const wedding={title:'Our wedding',body:'Julia Brandt and Samuel Ortiz invite you.\n\nSamuel is looking forward to it.'},weddingHe={title:'החתונה שלנו',body:'יוליה כהן וסמי אוחיון מזמינים אתכם.\n\nסמי מחכה לכם.'}
  for(const message of ['Change the name to Samuel Ortega.','The groom\'s name is Samuel Ortega','change ortiz to ortega lol'])assert.deepEqual(ask(message,wedding)?.doc,all(wedding,['Samuel Ortiz','Samuel Ortega']),message)
  assert.deepEqual(ask('שם החתן הוא סמי אוחנה',weddingHe).doc,all(weddingHe,['סמי אוחיון','סמי אוחנה']))
  // A family name alone does not replace the first name.
  assert.equal(ask("Change Samuel's name to Ortega.",wedding).content,'I did not change anything, because I am not sure what the whole new name is. If it is “Samuel Ortega”, write: “Samuel Ortega instead of Samuel Ortiz”.')
  assert.match(ask('תשנה את השם של סמי לאוחנה',weddingHe).content,/^לא שיניתי כלום, .*כתבו: "סמי אוחנה במקום סמי אוחיון"\.$/u)
  // Another person may be meant, whom only the verb or a short word shows.
  for(const text of ['Dear Dana,\n\nWill took good care of my mother.\n\nThank you','Dear Dana,\n\nAsk Will for the key.\n\nThank you'])assert.equal(ask('Her name is Noa Cohen',{title:'Letter',body:text})?.doc,undefined,text)
  for(const text of ['שלום מאיה,\n\nאפשר לבקש את המפתח מתום.\n\nתודה','שלום מאיה,\n\nאפשר לקבל את המפתח מאלמז.\n\nתודה'])assert.equal(ask('השם שלה הוא נועה כהן',{title:'מכתב',body:text})?.doc,undefined,text)
  assert.ok(ask('Her name is Noa Cohen',{title:'Letter',body:'Dear Dana,\n\nWill you come to the party? Please ask for the key.\n\nThank you'}).doc)
  assert.ok(ask('השם שלה הוא נועה כהן',{title:'מכתב',body:'שלום מאיה,\n\nאפשר לקבל את החבילה מהדואר.\n\nתודה'}).doc)
  // A family name and a weekday are no first names behind a short word.
  assert.match(ask('תשנה את השם לנועה לוי',{title:'הודעה',body:'גברת כרמי תבוא ביום שישי עם דנה כהן.'}).content,/1\. "גברת כרמי".*2\. "דנה כהן"/su)
  assert.doesNotMatch(ask('תשנה את השם לנועה לוי',{title:'הודעה',body:'גברת כרמי תבוא ביום שישי עם דנה כהן.'}).content,/"רמי"|"ישי"/u)
})

test('the message says whose name it is',()=>{
  for(const message of ["The cat's name is Simba.",'Our cat is called Simba','Hey, you wrote Milo but his name is Simba.',"Change the cat's name to Simba"])assert.deepEqual(ask(message,cat)?.doc,all(cat,['Milo','Simba']),message)
  for(const message of ['החתולה נקראת מיצי','השם של החתולה הוא מיצי','קוראים לחתולה מיצי','תשני את השם של החתולה למיצי'])assert.deepEqual(ask(message,catHe)?.doc,all(catHe,['פיצי','מיצי']),message)
  // The answer asks for a name without a capital letter, and "yes" takes it.
  const asked=ask('change the cat name to simba',cat)
  assert.match(asked.content,/If “Milo” should become “Simba”, write “yes”\.$/u)
  assert.deepEqual(ask('yes',cat,{request:'change the cat name to simba',answer:asked.content,changed:false})?.doc,all(cat,['Milo','Simba']))
  assert.equal(ask('The cat is called Milo',cat).content,'I did not change anything. The document already says “Milo”.')
  // Another animal and a wish about the name say nothing about this text.
  for(const message of ["My dog's name is Rex.",'Change the cat name to something nicer','What is the name of the cat?'])assert.equal(ask(message,cat),undefined,message)
  for(const message of ['הכלב שלי נקרא רקס','איך קוראים לחתולה?'])assert.equal(ask(message,catHe),undefined,message)
})

test('the role of a person is not a new name',()=>{
  const dunn=all(absence,['Ms. Donovan','Ms. Dunn']),dagan=all(absenceHe,['גברת דורון','גברת דגן'])
  for(const message of ['Ms. Dunn is the teacher, not Ms. Donovan','The teacher is Ms. Dunn, not Ms. Donovan',"Her name isn't Donovan but Dunn"])assert.deepEqual(ask(message,absence)?.doc,dunn,message)
  for(const message of ['גברת דגן היא המורה, לא גברת דורון','המורה היא גברת דגן, לא גברת דורון','לא קוראים לה דורון אלא דגן'])assert.deepEqual(ask(message,absenceHe)?.doc,dagan,message)
  // Nobody is called "Ms. Dana".
  assert.deepEqual(ask('Dana is the teacher, not Ms. Donovan.',absence).doc,all(absence,['Ms. Donovan','Dana']))
  assert.deepEqual(ask('דנה היא המורה, לא גברת דורון',absenceHe).doc,all(absenceHe,['לגברת דורון','לדנה']))
  // "הבן" is the son and not somebody called Ben.
  for(const message of ['הבן שלי נקרא רועי כרמי','רועי כרמי הוא התלמיד, לא איתי כרמי'])assert.deepEqual(ask(message,absenceHe)?.doc,all(absenceHe,['איתי כרמי','רועי כרמי']),message)
  // A name that is only denied does not say the right one, and the model must not make one up.
  for(const message of ["The teacher's name is not Donovan","it's not Donovan","The name isn't Donovan"])assert.equal(ask(message,absence)?.content,'I did not change anything, because you did not say the new name. Write for example: “Change the name to Noa Cohen”.',message)
  for(const message of ['השם שלה לא דורון','זה לא דורון','לא קוראים לה דורון','השם של המורה הוא לא דורון'])assert.match(ask(message,absenceHe)?.content??'',/^לא שיניתי כלום, כי לא כתבתם מה השם החדש\./u,message)
  // The document is right already.
  for(const message of ['My son is called Liam',"My son's name is Liam, not Leo."])assert.match(ask(message,absence)?.content??'',/^I did not change anything\. The document already says “Liam”/u,message)
  for(const message of ['הבן שלי נקרא איתי','קוראים לו איתי, לא איתן'])assert.match(ask(message,absenceHe)?.content??'',/^לא שיניתי כלום\. במסמך כבר כתוב "איתי"/u,message)
  // The family name shows that the son is meant, but not who else could be.
  assert.match(ask('The student is called Leo Carter',absence).content,/1\. “Liam Carter”/u)
  // The doctor of the letter has no name, and a wish about a file or a remark is no correction.
  for(const message of ['The doctor is called Dr. Stern.','Change the name of the file to Absence','Helen is the mother, not Liam','She is not Donovan\'s friend'])assert.equal(ask(message,absence),undefined,message)
  assert.match(ask("it's not Tuesday",absence).content,/^I did not change anything, because “Tuesday” is not in the document\.$/u)
  for(const message of ['זה לא נכון','הוא לא בא','תבוא איתי, לא איתו'])assert.equal(ask(message,absenceHe),undefined,message)
})

test('a street without a number changes only the street',()=>{
  for(const message of ['Change the street to Cedar Street.','change the street name to cedar street','It was actually on Cedar Street','change the street to cedar'])assert.deepEqual(ask(message,cat)?.doc,all(cat,['Maple Street','Cedar Street']),message)
  for(const message of ['תשני לרחוב הזית','זה היה בעצם ברחוב הזית','תשני את הרחוב לרחוב הזית','תשנה את שם הרחוב לרחוב הזית','הזית במקום הדקל','לא הדקל אלא הזית'])assert.deepEqual(ask(message,catHe)?.doc,all(catHe,['רחוב הדקל','רחוב הזית']),message)
  // "לזית" hides whether the street is called הזית or זית, and both proposals work.
  assert.equal(ask('תשני את הרחוב לזית',catHe).content,'לא שיניתי כלום, כי לא ברור לי איך כותבים את השם החדש, "הזית" או "זית". כתבו למשל: "רחוב הזית במקום רחוב הדקל" או "רחוב זית במקום רחוב הדקל".')
  for(const name of ['הזית','זית'])assert.deepEqual(ask('רחוב '+name+' במקום רחוב הדקל',catHe).doc,all(catHe,['רחוב הדקל','רחוב '+name]))
  for(const message of ['הדקל יפה','אני גרה ליד הדקל, לא ליד הזית'])assert.equal(ask(message,catHe),undefined,message)
  // With a number the answer asks, because the number may be another one as well.
  assert.match(ask('Change it to Cedar Street',notice).content,/If “Oak Street” should become “Cedar Street”, write “yes”\.$/u)
  assert.deepEqual(ask('yes',notice,{request:'Change it to Cedar Street',answer:ask('Change it to Cedar Street',notice).content,changed:false}).doc,all(notice,['21 Oak Street','21 Cedar Street']))
  assert.match(ask('תשנה לרחוב הזית',noticeHe).content,/אם צריך לשנות את "רחוב האלון" ל"רחוב הזית", כתבו "כן"\.$/u)
  assert.equal(ask('Tom saw a grey cat on Cedar Street yesterday',cat),undefined)
  assert.equal(ask('Little Steps is now called Rainbow Kindergarten',cat),undefined)
  assert.deepEqual(ask('Rainbow Kindergarten instead of Little Steps',{title:'Little Steps Kindergarten',body:'We open on Monday.'}).doc.title,'Rainbow Kindergarten')
})

test('the first letter of a Hebrew name is not a short word in front of it',()=>{
  const michal={title:'חוג קרמיקה',body:`הורים יקרים,

מיכל רגב תלמד בחוג החדש. קיבלנו ממיכל רגב את רשימת החומרים, ומר כספי יביא את המנורה ואת הנורה.

תודה,
המזכירות`}
  const mika=all(michal,['מיכל רגב','מיקה רגב']),sir=all(michal,['מר כספי','מר כספין'])
  for(const message of ['תשנה מיכל רגב למיקה רגב','תשנה את השם מיכל רגב למיקה רגב','תשני את השם ממיכל רגב למיקה רגב','תחליפי את מיכל רגב במיקה רגב','מיקה רגב במקום מיכל רגב'])assert.deepEqual(ask(message,michal)?.doc,mika,message)
  for(const message of ['תשנה את השם של מר כספי למר כספין','תשנה את מר כספי לומר כספין','תשני ממר כספי למר כספין'])assert.deepEqual(ask(message,michal)?.doc,sir,message)
  assert.match(ask('תשנה מר כספי לכספין',michal).content,/^לא שיניתי כלום, .*"מר כספי"/u)
  // "המנורה" shows that a lamp is one word. The bulb in it stays.
  assert.deepEqual(ask('תחליף את "נורה" ב"מנורת לילה"',michal).doc,all(michal,['הנורה','המנורת לילה']))
  // "לגיל כהן" is Gil Cohen, although the same letters can mean an age.
  const gil={title:'קבלה',body:'קיבלנו מגיל כהן 200 ש"ח. הקבלה נשלחה לגיל כהן.'}
  assert.deepEqual(ask('תשנה את גיל כהן לדנה לוי',gil).doc,all(gil,['גיל כהן','דנה לוי']))
  assert.deepEqual(ask('זה לאורה כהן, לא לגיל כהן',gil).doc,all(gil,['גיל כהן','אורה כהן']))
  // Marina is not Rina.
  const marina={title:'קבלה',body:'רינה כהן שילמה. קיבלנו גם ממרינה כהן 200 ש"ח.'}
  assert.deepEqual(ask('תשנה את רינה כהן לדנה לוי',marina).doc,all(marina,['רינה כהן שילמה','דנה לוי שילמה']))
})

test('the same day of two months are two dates',()=>{
  const move={title:'Moving',body:'We move on August 1. School starts on September 1, and lunch is at 1:00.'},moveHe={title:'מעבר דירה',body:'אנחנו עוברים ב-1 באוגוסט. הלימודים מתחילים ב-1 בספטמבר.'}
  assert.deepEqual(ask('Put August 15 instead of the 1st',move).doc,all(move,['August 1.','August 15.']))
  assert.deepEqual(ask('שימי 15 באוגוסט במקום ה-1',moveHe).doc,all(moveHe,['1 באוגוסט','15 באוגוסט']))
  const list=ask('Change the 1st to the 15th',move)
  assert.match(list.content,/^I did not change anything, because “1st” stands in 2 places:/u)
  assert.deepEqual(ask('the last one',move,{request:'Change the 1st to the 15th',answer:list.content,changed:false}).doc,all(move,['September 1','September 15']))
  const listHe=ask('תשני את ה-1 ל-15',moveHe)
  assert.match(listHe.content,/^לא שיניתי כלום, כי "1" מופיע ב-2 מקומות:/u)
  assert.deepEqual(ask('הראשון',moveHe,{request:'תשני את ה-1 ל-15',answer:listHe.content,changed:false}).doc,all(moveHe,['1 באוגוסט','15 באוגוסט']))
  // Two times of the day are two times.
  const open={title:'Opening hours',body:'We open at 7:00 and close at 19:00.'}
  assert.match(ask('Change 7 to 8',open)?.content??'',/^I did not change anything/u)
  assert.deepEqual(ask('Change 7:00 to 8:00',{title:'Plan',body:'Breakfast is at 7:00. Come at 7:00.'}).doc.body,'Breakfast is at 8:00. Come at 8:00.')
})

test('one number with several meanings leads to a question, and a day or an hour is found without its month',()=>{
  const cake={title:'Pancakes',body:'You need 3 eggs, 3 cups of flour and 2 bowls. The recipe is for 3 people.'},cakeHe={title:'חביתיות',body:'צריך 3 ביצים, 3 כוסות קמח ו-2 קערות. המתכון ל-3 אנשים.'}
  for(const message of ['Change 3 to 4','4 instead of 3'])assert.match(ask(message,cake).content,/^I did not change anything, because “3” stands in 3 places:\n+1\. “3 eggs”: “You need[^\n]+\n2\. “3 cups”: “You need[^\n]+\n3\. “The recipe/u,message)
  for(const message of ['תשנה 3 ל-4','תחליף את ה-3 ב-4','4 במקום 3'])assert.match(ask(message,cakeHe).content,/^לא שיניתי כלום, כי "3" מופיע ב-3 מקומות:\n+1\. "3 ביצים": "צריך/u,message)
  for(const message of ['4 cups, not 3','change 3 cups to 4 cups'])assert.deepEqual(ask(message,cake)?.doc,all(cake,['3 cups','4 cups']),message)
  for(const message of ['4 כוסות, לא 3','תשני את 3 הכוסות ל-4'])assert.deepEqual(ask(message,cakeHe)?.doc,all(cakeHe,['3 כוסות','4 כוסות']),message)
  const trip={title:'Trip',body:'The bus leaves at 8:00 from gate 8. The ticket costs $8, and 8 children come along.'}
  assert.deepEqual(ask('9 children, not 8',trip).doc,all(trip,['8 children','9 children']))
  // A gate, a price and a house are no children.
  assert.equal(ask('9 children, not 8',{title:'Trip',body:'We meet at gate 8 and pay $8. The address is 8 Oak Street.'}),undefined)
  const run={title:'Plan',body:'Week 1: run 3 km. Week 2: run 5 km.'}
  assert.equal(ask('change week 2 to 6 km',run),undefined)
  assert.deepEqual(ask('week 3, not week 2',run).doc,all(run,['Week 2','Week 3']))
  // "the 9th" and "ה-9" stand in the text without a month.
  const day={title:'Dentist',body:'Your appointment is on the 9th at 3:00. Please call before the 7th.'},dayHe={title:'תור',body:'התור הוא ב-9 לחודש בשעה 3:00. נא להתקשר לפני ה-7.'}
  for(const message of ["It's the 10th, not the 9th",'change the 9th to the 10th','it is on March 10, not on the 9th'])assert.deepEqual(ask(message,day)?.doc,all(day,['9th','10th']),message)
  for(const message of ['ה-10 ולא ה-9','תשנה את ה-9 ל-10'])assert.deepEqual(ask(message,dayHe)?.doc,all(dayHe,['ב-9','ב-10']),message)
  assert.match(ask('the 4th, not the 3rd',{title:'Party',body:'We are on the 3rd floor. The party is on May 3.'}).content,/1\. “We are on the 3rd floor\.”\n2\. “The party is on May 3\.”/u)
  // The hour can be a word, and other numbers are no hours.
  const end={title:'Party',body:'We bring five plates and end at five.'}
  assert.deepEqual(ask('it ends at six, not at five',end).doc,all(end,['at five','at six']))
  assert.equal(ask('it ends at six, not at five',{title:'Party',body:'We bring five plates.'}),undefined)
  assert.deepEqual(ask('open until 6, not 5',{title:'Shop',body:'Open from 9 to 5.'}).doc.body,'Open from 9 to 6.')
  // The program does not read "half past three", so it does not say what is missing.
  assert.equal(ask('4:30, not 3:30',{title:'Party',body:'We start at half past three. Lunch is at noon.'}),undefined)
  assert.equal(ask('16:30 במקום 15:30',{title:'מסיבה',body:'מתחילים בשלוש וחצי. ארוחה ב-12:00.'}),undefined)
  // "בשני" keeps its first letter, although שני is a name.
  assert.equal(ask('בשני במאי, לא בראשון במאי',{title:'מסיבה',body:'המסיבה בראשון במאי בגינה.'}).doc.body,'המסיבה בשני במאי בגינה.')
})

test('a word that the document does not use leads to a question',()=>{
  const room={title:'Room from September 1',body:'A bright room is free from September 1. You can see it on Wednesday between 5 pm and 7 pm. The rent is $780.'}
  assert.match(ask('Change the viewing day to Friday',room).content,/If “Wednesday” should become “Friday”, write “yes”\.$/u)
  assert.match(ask('change the move-in date to October 1',room).content,/If “September 1” should become “October 1”, write “yes”\.$/u)
  assert.deepEqual(ask('free from October 1, not September',{title:'Room',body:room.body}).doc.body,room.body.replace('September 1','October 1'))
  assert.match(ask('Change the RSVP date to May 15',{title:'Party',body:'We celebrate on June 21. Please answer by May 10.'}).content,/1\. June 21.*2\. May 10/su)
  assert.deepEqual(ask('Could you please change the end date to March 6?',absence).doc,all(absence,['March 5','March 6']))
  assert.deepEqual(ask('התאריך של הסוף צריך להיות 6 במרץ',absenceHe).doc,all(absenceHe,['5 במרץ','6 במרץ']))
  assert.deepEqual(ask('Can you please change that number to $150?',cat).doc,all(cat,['$100','$150']))
  assert.deepEqual(ask('hey can u change sunday to saturday please',cat).doc,all(cat,['Sunday','Saturday']))
  assert.deepEqual(ask('תכתבו יום שישי במקום יום ראשון',catHe).doc,all(catHe,['יום ראשון','יום שישי']))
  assert.deepEqual(ask('שימי 400 ש"ח במקום 300',catHe).doc,all(catHe,['300 ש"ח','400 ש"ח']))
  // No date stands in this text, so the model would have to make one up.
  assert.match(ask('Change the date.',cat).content,/^I did not change anything, because you did not say the new date\./u)
  assert.match(ask('תשני את התאריך',catHe).content,/^לא שיניתי כלום, כי לא כתבתם מה התאריך החדש\./u)
  // A meeting that the text does not name is for the model.
  assert.equal(ask('Postpone the meeting to Thursday.',{title:'Heating',body:'The heating has been off since Monday and it was cold on Tuesday.'}),undefined)
})

test('a literal command changes exactly the places that the correction changed',()=>{
  const run=(text,command)=>{
    const edits=[...command.matchAll(/Replace "([^"]+)" with "([^"]+)"/gu)].map(m=>[m[1],m[2]]),spans=[]
    for(const [find,now] of edits){
      assert.ok(text.includes(find),find)
      for(let at=text.indexOf(find);at>=0;at=text.indexOf(find,at+find.length))spans.push([at,at+find.length,now])
    }
    spans.sort((a,b)=>a[0]-b[0])
    assert.ok(spans.every((span,i)=>!i||spans[i-1][1]<=span[0]),command)
    return spans.reduceRight((now,[from,to,value])=>now.slice(0,from)+value+now.slice(to),text)
  }
  for(const [message,doc] of [['It is for Noa Cohen, not Dana Levi.',teacher],['It goes to Dr. Amy Stone-Katz, not Ms. Stone.',teacher],['Change the date to May 5 and the phone to 555-0199',notice],['It is 10:00, not 9:00, everywhere',notice],['זה בשביל נועה כהן, לא דנה לוי.',teacherHe],['הכתובת החדשה היא שדרות הרצל 5',noticeHe]]){
    const body={title:'',body:doc.body},{doc:after,pairs}=ask(message,body),command=literalCommand(body.body,after.body,pairs)
    assert.ok(command,message)
    assert.equal(run(body.body,command),after.body,message)
  }
  // Quotation marks inside the words and new lines cannot be written this way.
  assert.equal(literalCommand('שלום ד"ר לוי','שלום ד"ר כהן',[{was:'לוי',now:'כהן'}]),'Replace "לוי" with "כהן"')
  assert.equal(literalCommand('ד"ר לוי, ד"ר לוין','ד"ר כהן, ד"ר לוין',[{was:'לוי',now:'כהן'}]),'Replace "לוי," with "כהן,"')
  assert.equal(literalCommand('“Dana” met Dana Levi','“Noa” met Dana Levi',[{was:'Dana',now:'Noa'}]),undefined)
  assert.equal(literalCommand('Regards,','Regards,\nNoa',[{was:'',now:'\nNoa'}]),undefined)
  assert.equal(literalCommand('מטבח: 1,800 ש"ח','מטבח: 2,500 ש"ח',[{was:'1,800 ש"ח',now:'2,500 ש"ח'}]),'Replace "1,800" with "2,500"')
  // A command stays inside one cell of a table.
  assert.equal(literalCommand('Dana\tLevi\nDana Levi','Noa\tLevi\nDana Levi',[{was:'Dana',now:'Noa'}]),undefined)
})

test('a fact that is wrong is asked for and never made up',()=>{
  for(const [message,doc,question,value,expected] of [
    ['Change the phone number',notice,/you did not say the new phone number/u,'555-0199',all(notice,['555-0133','555-0199'])],['The date is wrong',notice,/you did not say the new date/u,'May 6',all(notice,['May 4','May 6'])],
    ['My old number was 555-0133',notice,/you did not say the new phone number/u,'555-0199',all(notice,['555-0133','555-0199'])],['Change the address',notice,/you did not say the new address/u,'25 Oak Street',all(notice,['21 Oak Street','25 Oak Street'])],
    ['התאריך לא נכון',noticeHe,/לא כתבתם מה התאריך החדש/u,'6 במאי',all(noticeHe,['4 במאי','6 במאי'])],['המספר השתנה',noticeHe,/לא כתבתם מה מספר הטלפון החדש/u,'03-5550199',all(noticeHe,['03-5550133','03-5550199'])],
    ['הכתובת שגויה',noticeHe,/לא כתבתם מה הכתובת החדשה/u,'הרצל 7',all(noticeHe,['האלון 21','הרצל 7'])]
  ]){
    const asked=ask(message,doc)
    assert.equal(asked?.doc,undefined,message)
    assert.match(asked?.content??'',question,message)
    assert.deepEqual(ask(value,doc,{request:message,answer:asked.content,changed:false})?.doc,expected,message+' '+value)
  }
  assert.match(ask('My old number was 555-0170',notice).content,/“555-0170” is not in the document/u)
  // The next sentence has the right value.
  for(const [message,doc,expected] of [['The date is wrong. It is May 6.',notice,all(notice,['May 4','May 6'])],['My old number was 555-0142. The new one is 555-0199.',teacher,all(teacher,['555-0142','555-0199'])],
    ['המספר הישן שלי היה 03-5550142, החדש הוא 03-5550199',teacherHe,all(teacherHe,['03-5550142','03-5550199'])]]){
    const now=ask(message,doc)
    assert.deepEqual(now?.doc,expected,message)
    assert.doesNotMatch(now.content,/still open|עדיין פתוח/u,message)
  }
  assert.doesNotMatch(ask('The name is wrong. It should be Noa Cohen, not Dana Levi.',teacher).content,/still open/u)
  // An earlier message has the right date, and the model sees it.
  assert.equal(correction('The date is wrong',notice,false,undefined,['Write a notice: no water on Tuesday, May 6.']),undefined)
  for(const message of ['The letter is wrong','That is not right','The tone is wrong','wrong','The date is wrong, right?','המכתב לא נכון','זה לא נכון'])assert.equal(ask(message,he(message)?noticeHe:notice),undefined,message)
})

test('a wrong month changes only the month of the date',()=>{
  const july=all(plan,['June 21','July 21']),julyHe=all(planHe,['21 ביוני','21 ביולי'])
  for(const message of ['It is in July, not in June','change June to July','July instead of June','The wedding is in July, not June'])assert.deepEqual(ask(message,plan)?.doc,july,message)
  for(const message of ['זה ביולי, לא ביוני','תשני יוני ליולי','לא ביוני אלא ביולי'])assert.deepEqual(ask(message,planHe)?.doc,julyHe,message)
  assert.deepEqual(ask('It is in July, not in June',{title:'Plan',body:'The fair is on 21/6.\n\nWe meet on 03.06.'})?.doc,undefined)
  assert.equal(ask('change June to July',{title:'Plan',body:'The fair is on Sunday, June 21, 2026.\n\nThe hall is ours from June 20.'}).doc.body,'The fair is on Sunday, July 21, 2026.\n\nThe hall is ours from July 20.')
  assert.equal(ask('It is in June, not in July',plan).content,'I did not change anything. The document already says “June”, and “July” is not in it.')
  // There is no February 30.
  assert.equal(ask('It is in February, not in March',{title:'Plan',body:'We meet on March 30.'}),undefined)
})

test('a value that is only denied is asked for',()=>{
  assert.equal(ask("It's not June 21",plan).content,'I did not change anything, because you did not say the new date. Write for example: “Change the date to March 12”.')
  assert.match(ask('Dinner is not at 18:30',plan).content,/you did not say the new time/u)
  assert.match(ask('זה לא ב-21 ביוני',planHe).content,/^לא שיניתי כלום, כי לא כתבתם מה התאריך החדש\./u)
  assert.match(ask('ארוחת הערב לא ב-19:30',planHe).content,/^לא שיניתי כלום, כי לא כתבתם מה השעה החדשה\./u)
  // "Tuesday not Thursday" says both.
  for(const message of ['19:00 not 18:30','it should be 19:00 not 18:30'])assert.deepEqual(ask(message,plan)?.doc,all(plan,['18:30','19:00']),message)
  for(const message of ["It's not good","We are not open on June 21"])assert.equal(ask(message,plan),undefined,message)
  assert.match(ask("It's not May 1",plan).content,/^I did not change anything, because “May 1” is not in the document\.$/u)
})

test('praise, questions and news ask for no change, and a wish next to them does',()=>{
  const answer={role:'assistant',content:'',writing:{id:'letter'}},none=text=>praised(text,answer,'letter')||leavesAsIs(text)||asksNoChange(text)
  for(const text of ['I like it. It sounds friendly, not stiff.',"It's perfect, not one word too many.",'Well done!','That is exactly what I wanted.','There is no need to change the date.','Keep it exactly like that.','Keep it exactly how it is.','Leave it just like that.','No changes needed, thanks!','The letter can stay as it is.',
    'Dana Levi called me today, not Noa Cohen.','My sister has a new phone, 0507654321.','My neighbour\'s number is 0507654321, do you think I should add it?','אהבתי. זה נשמע ידידותי, לא נוקשה.','מושלם, אין מילה מיותרת.','יפה מאוד. לא חסר כלום.','לא צריך לשנות את התאריך.','אל תשנה כלום','תשאירי הכל כמו שהוא',
    'זה בשביל נועה כהן או בשביל דנה לוי?','המספר של השכנה הוא 0507654321, כדאי להוסיף אותו?','דנה לוי התקשרה אליי היום, לא נועה כהן.','לאחותי יש טלפון חדש, 0507654321.'])assert.ok(none(text),text)
  for(const text of ['It sounds stiff.','It is not friendly enough.','It is good, not great.','I like it, but make it shorter.','I like it. Make it shorter.',"Don't change the date, change the time.",'Do not change the names, only the dates','There is no need to mention the price.','Can you make it shorter?','Could it be warmer?',
    'My boss told me to make it shorter.','My name is Noa Levi.','The party starts at 5.','It should sound friendly, not stiff.','Keep it short.','Leave the first paragraph as it is and shorten the rest','אפשר לקצר?','קצר יותר?','זה לא מספיק ידידותי','אהבתי, אבל תקצר','אל תשנה את התאריך, רק את השעה','אין צורך להזכיר את המחיר','אחותי ביקשה שיהיה קצר יותר','תשאיר רק את הפתיחה'])assert.ok(!none(text),text)
  // "I like that" can accept what the chat offered.
  assert.ok(!praised('I like that.',{role:'assistant',content:'I can also make it shorter. Would you like that?'},'letter'))
  assert.ok(praised('I like that.',{role:'assistant',content:'The letter thanks the tenants.'},'letter'))
})

test('a message that asks for something else goes to the model',()=>{
  for(const [message,doc] of [
    ['Is it for Noa Cohen, not Dana Levi?',teacher],['Who is Dana Levi?',teacher],["Don't change Dana Levi to Noa Cohen.",teacher],['If it is for Noa Cohen, not Dana Levi, what changes?',teacher],
    ['It is for Noa Cohen, not Dana Levi, and make it shorter.',teacher],['Write a letter for Noa Cohen, not Dana Levi.',teacher],['It should be warm, not formal.',teacher],
    ['Make it one page, not two.',teacher],['A letter, not a list.',teacher],['In Hebrew, not English.',teacher],['He said "Dana, not Noa".',teacher],["My sister's number is 555-0199.",teacher],
    ['The number of the plumber is 555-0199.',notice],['Is the number 555-0133 right?',notice],['Great letter, not too long.',teacher],['I like Tuesday, not Wednesday',notice],['Dana Levi is wonderful, isn\'t she?',teacher],
    ['האם זה בשביל נועה כהן, לא דנה לוי?',teacherHe],['מי זאת דנה לוי?',teacherHe],['אל תחליף את דנה לוי בנועה כהן',teacherHe],['זה מכתב יפה, לא ארוך מדי',teacherHe],
    ['המספר של אחותי הוא 050-1112233',teacherHe],['תכתוב מכתב לנועה כהן, לא לדנה לוי',teacherHe],['שיהיה קצר, לא ארוך',teacherHe],['בעברית, לא באנגלית',teacherHe],['התקשרתי אתמול, לא היום',noticeHe]
  ]){
    const result=ask(message,doc)
    assert.equal(result?.doc,undefined,message+' '+result?.content)
  }
})

test('the name of the sender goes under the letter and not into its greeting',()=>{
  for(const message of ['My name is Noa Levi.','I am Noa Levi','Sign it Noa Levi','Sign the letter with my name, Noa Levi.','By the way, my name is Noa Levi.','The letter is from Noa Levi'])
    assert.deepEqual(ask(message,teacher)?.doc,all(teacher,['[Your Name]','Noa Levi']),message)
  for(const message of ['קוראים לי נועה לוי.','שמי נועה לוי','השם שלי הוא נועה לוי','תחתום בשם נועה לוי','אני נועה לוי','המכתב הוא מנועה לוי'])
    assert.deepEqual(ask(message,teacherHe)?.doc,all(teacherHe,['[שמך]','נועה לוי']),message)
  const body='Dear Ms. Stone,\n\nPlease send me the forms.'
  for(const [end,after] of [['\n\nSincerely,','\n\nSincerely,  \nNoa Levi'],['\n\nSincerely,\nNoa','\n\nSincerely,\nNoa Levi'],['\n\nSincerely,\n\nName: ________','\n\nSincerely,\n\nName: Noa Levi'],['','\n\nNoa Levi']])
    assert.equal(ask('My name is Noa Levi.',{title:'Forms',body:body+end})?.doc?.body,body+after)
  // A company below the farewell stays there.
  assert.equal(ask('My name is Noa Levi.',{title:'Forms',body:body+'\n\nSincerely,\nLevi Garden Care'}).doc.body,body+'\n\nSincerely,\nNoa Levi  \nLevi Garden Care')
  for(const [message,doc] of [['My name is Noa Levi.',{title:'Tips',body:'- Water the plants\n- Open a window'}],['קוראים לי נועה לוי',{title:'טיפים',body:'- להשקות את העציצים\n- לפתוח חלון'}]]){
    const result=ask(message,doc)
    assert.equal(result.doc,undefined)
    assert.match(result.content,/no place for a signature|אין במסמך מקום לחתימה/u)
  }
  for(const [message,doc] of [['What is my name?',teacher],['My name is missing.',teacher],['I am happy',teacher],['I am Dutch',teacher],['קוראים לי מהעבודה',teacherHe],['קוראים לי שוב מהמשרד',teacherHe],['אני עייפה',teacherHe],['אני מרוצה מאוד',teacherHe],['איך קוראים לי?',teacherHe]])
    assert.equal(ask(message,doc)?.doc,undefined,message)
})

test('a letter without a farewell is signed at its end, and nobody else loses his place there',()=>{
  const letter={title:'',body:'Hi Ruth,\n\nI will water your plants.\n\nDana'},letterHe={title:'',body:'היי רות,\n\nאני אשקה את העציצים.\n\nדנה'}
  assert.equal(correction('My name is Noa Levi.',letter,false).doc.body,letter.body.replace('Dana','Noa Levi'))
  assert.equal(correction('קוראים לי נועה לוי.',letterHe,true).doc.body,letterHe.body.replace('דנה','נועה לוי'))
  assert.equal(correction('My name is Noa Levi.',{title:'',body:letter.body.replace('\n\nDana','')},false).doc.body,letter.body.replace('Dana','Noa Levi'))
  for(const end of ['These people come:\nTom Berg\nDana Klein','Please call:\n\nDana Klein','- Tom Berg\n- Dana Klein']){
    const body='Hi Ruth,\n\nThe party is on Friday.\n\n'+end
    assert.equal(correction('My name is Noa Levi.',{title:'',body},false).doc.body,body+'\n\nNoa Levi',end)
  }
  // "Daniel is mine" can be about a son or a dog.
  for(const body of [letter.body,letter.body.replace('Dana','Kind regards,\nDana')])
    for(const remark of ['Daniel is mine','Mine is Daniel','Daniel Cohen is mine.'])assert.equal(correction(remark,{title:'',body},false),undefined,remark)
  for(const body of [letterHe.body,letterHe.body.replace('דנה','בברכה,\nדנה')])
    for(const remark of ['דניאל זה שלי','דניאל שלי','שלי זה דניאל'])assert.equal(correction(remark,{title:'',body},true),undefined,remark)
})

test('several corrections in one message are all done, and an open one is named',()=>{
  const result=ask('It is for Noa Cohen, not Dana Levi. My new phone is 555-0199.',teacher)
  assert.match(result.doc.body,/Noa Cohen, who taught[\s\S]*555-0171[\s\S]*reach me at 555-0199/u)
  const both=ask('Change Dana Levi to Noa Cohen and Tom Levi to Tim Levi.',teacher)
  assert.match(both.doc.body,/^Tim Levi, our music teacher/mu)
  assert.doesNotMatch(both.content,/“Tom Levi” is as before/u)
  const open=ask('The date is May 5, not May 4. It starts at 8:30, not at 7:30.',notice)
  assert.deepEqual(open.doc,all(notice,['May 4','May 5']))
  assert.match(open.content,/One thing is still open, because “7:30” is not in the document/u)
})

test('a discount is calculated and written below the only total',()=>{
  const offer={title:'Offer',body:'Dear Berg family,\n\nLiving room: $600\nHallway: $400\n\n**Total: $1,000**\n\nA deposit of $300 is due before we start.\n\nKind regards,\nNoa'}
  const offerHe={title:'הצעת מחיר',body:'משפחת ברג היקרה,\n\n- סלון: 1,800 ש"ח\n- מסדרון: 1,200 ש"ח\n- סה"כ: 3,000 ש"ח\n\nבברכה,\nנועה'}
  const give=(message,doc)=>{const wish=discountIn(message,doc);return wish&&withDiscount(doc,wish,he(message))}
  for(const message of ['Give them a 10% discount.','Take 10% off, please','Can you give them ten percent off?','They get a 10% discount.','Lower the total price by 10 percent']){
    const result=give(message,offer)
    assert.equal(result?.doc?.body,offer.body.replace('**Total: $1,000**','**Total: $1,000**  \n**Discount (10%): $100**  \n**Total after discount: $900**'),message)
    assert.match(result.content,/\$1,000 minus \$100 is \$900\. Nothing else was changed.*Please check this line, it is as before: “A deposit of \$300/u)
  }
  for(const message of ['תן להם 10% הנחה','תעשה להם הנחה של עשרה אחוז','תוריד להם 10% מהמחיר','מגיע להם 10% הנחה','תן להם 10% הנחה מהסה"כ'])
    assert.equal(give(message,offerHe)?.doc?.body,offerHe.body.replace('- סה"כ: 3,000 ש"ח','- סה"כ: 3,000 ש"ח\n- הנחה (10%): 300 ש"ח\n- סה"כ אחרי הנחה: 2,700 ש"ח'),message)
  // The next discount replaces the first one.
  assert.match(give('Give them a 20% discount.',give('Give them a 10% discount.',offer).doc).doc.body,/\*\*Discount \(20%\): \$200\*\* {2}\n\*\*Total after discount: \$800\*\*\n/u)
  // A table keeps its columns.
  assert.match(give('Give them a 10% discount.',{title:'Offer',body:'| Work | Price |\n|---|---|\n| Hall | $400 |\n| Total | $400 |'}).doc.body,/\| Total \| \$400 \|\n\| Discount \(10%\) \| \$40 \|\n\| Total after discount \| \$360 \|$/u)
  assert.match(give('Give them a discount.',offer).content,/^I did not change anything, because I do not know how large/u)
  for(const message of ['Give them a 10% discount on the hallway.','Give them a 10% discount if they pay in cash.','Is a 10% discount too much?','I got a 10% discount.','No 10% discount.','Raise the price by 10%.','Give them a 200% discount.',
    'תן להם 10% הנחה על המסדרון','תן להם 10% הנחה אם הם משלמים במזומן','קיבלתי 10% הנחה','כמה זה 10% הנחה?','אל תיתן להם 10% הנחה'])assert.equal(give(message,offer),undefined,message)
  assert.equal(give('Give them a 10% discount.',teacher),undefined)
  assert.equal(give('Give them a 10% discount.',{...offer,body:offer.body+'\nTotal with tax: $1,200'}),undefined)
  // With a condition the model writes the text. It gets the sums.
  for(const message of ['Give them a 10% discount on the hallway.','They get 10% off if they pay in cash.','תן להם 10% הנחה על המסדרון','תעשה להם הנחה של 10% אם הם משלמים במזומן'])assert.equal(documentChange(message),true,message)
  for(const message of ['I got 10% off.','מגיע לי הנחה של 10%','תן לי 10% הנחה','כמה הנחה לתת להם?','תן לי רעיונות להנחות'])assert.equal(documentChange(message),false,message)
  assert.match(discountSums('Give them a 10% discount on the hallway.',offer),/10% of \$400 is \$40 and leaves \$360\..*10% of \$1,000 is \$100 and leaves \$900\./u)
  assert.equal(discountSums('Make it shorter.',offer),'')
})

test('other readers are a change of the document, an explanation for me is an answer',()=>{
  for(const message of ['Explain it for children.','Explain this to a ten-year-old.','Rewrite it so that kids understand it','Can you make it easier for children?','תסביר את זה לילדים.','תסביר את זה לילדים בכיתה ב','תכתוב את זה מחדש לילדים','תתאים את זה לילדים קטנים','אפשר להסביר את זה לילדים?']){
    assert.equal(otherReaders(message),'children',message)
    assert.equal(documentChange(message),true,message)
  }
  for(const message of ['Explain it for new residents.','תסביר את זה לדיירים'])assert.equal(otherReaders(message),'others',message)
  for(const message of ['Explain it to me.','Explain it like I am five.','I want to explain it to my kids.','Is it good for children?','Write a story for children.','תסביר לי את זה','תכתוב סיפור לילדים','זה מתאים לילדים?','אני רוצה להסביר את זה לילדים שלי'])assert.equal(otherReaders(message),undefined,message)
})

test('names that end or begin like a small word stay whole',()=>{
  const letter=(name,sign='Ruth')=>({title:'Letter',body:`Dear ${name},\n\nThank you for your visit. You can pay by credit card.\n\nBest wishes,\n${sign}`}),letterHe=(name,sign='רות')=>({title:'מכתב',body:`${name} היקרה,\n\nתודה על הביקור.\n\nבברכה,\n${sign}`})
  for(const name of ['Amit','Judit','Agathe','Orit','Thelma Cohen','Noa Levit'])for(const [request,was] of [[`It is for ${name}, not Dana Levi.`,'Dana Levi'],[`${name} instead of Dana Levi`,'Dana Levi'],[`Change Dana to ${name}`,'Dana']])
    if(was==='Dana Levi'?name.includes(' '):!name.includes(' '))assert.equal(ask(request,letter(was)).doc?.body,letter(name).body,request)
  assert.equal(ask('Replace "credit" with "debit"',letter('Dana')).doc.body,letter('Dana').body.replace('credit','debit'))
  for(const name of ['מרון','משי','מאיה','לביא','ברק','שירה','מיכל','לאה','בתיה','כרמל','ורד'])for(const request of [`זה ל${name}, לא לדנה`,`זה ${name} ולא דנה`,`תשנה את דנה ל${name}`,`תחליף את דנה ב${name}`,`${name} במקום דנה`,`קוראים לה ${name}, לא דנה`])
    assert.equal(ask(request,letterHe('דנה')).doc?.body.replace('היקר,','היקרה,'),letterHe(name).body,request)
  // A name after the title, with בן and van
  assert.equal(ask('זה לגברת בן דוד, לא לגברת לוי',letterHe('גברת לוי')).doc.body,letterHe('גברת בן דוד').body)
  assert.equal(ask('It is for Ms. van Dyk, not Ms. Levi.',letter('Ms. Levi')).doc.body,letter('Ms. van Dyk').body)
  // Nothing is cut off a name that nobody expects.
  for(const request of ['My name is An Cohen.','My name is Noa To.','Change Dana to An.','Change the name to An instead of Dana.','דנה צריך להיות שלי'])assert.equal(ask(request,letter('Dana','[Your name]'))?.doc,undefined,request)
  assert.equal(ask('It is for Mr. He, not Mr. Levi.',letter('Mr. Levi'))?.doc,undefined)
})

test('a person whose name is an ordinary word is found',()=>{
  const letter=(name,sign='[Your name]')=>({title:'Letter',body:`Dear ${name},\n\nThe price on this page is $85.\n\nBest wishes,\n${sign}`}),letterHe=(name,sign='רות')=>({title:'מכתב',body:`${name} היקרה,\n\nהמספר שלי הוא 050-1234567.\n\nבברכה,\n${sign}`})
  for(const name of ['Page','Price','Best','List'])for(const request of [`Change ${name} to Noa.`,`Change the name to Noa instead of ${name}.`,`It is for Noa, not ${name}.`,`Change the name from ${name} to Noa.`,`${name} should be Noa.`]){
    assert.equal(ask(request,letter(name)).doc.body,letter('Noa').body,request)
    assert.equal(ask(request,letter('Dana '+name)).doc.body,letter('Dana Noa').body,request)
  }
  for(const name of ['שלי','גבי','שני'])for(const request of [`זה לנועה, לא ל${name}`,`תשנה את ${name} לנועה`,`${name} צריך להיות נועה`,`נועה במקום ${name}`]){
    assert.equal(ask(request,letterHe(name)).doc.body,letterHe('נועה').body,request)
    assert.equal(ask(request,letterHe(name+' לוי')).doc.body,letterHe('נועה לוי').body,request)
  }
  // The word itself keeps its meaning.
  assert.equal(ask('Change the price to $90',letter('Mr. Price')).doc.body,letter('Mr. Price').body.replace('$85','$90'))
  assert.equal(ask('המספר שלי הוא 050-7654321',letterHe('שלי לוי')).doc.body,letterHe('שלי לוי').body.replace('1234567','7654321'))
  assert.equal(ask('השם שלי הוא נועה',letterHe('שלי לוי')).doc.body,letterHe('שלי לוי','נועה').body)
})

test('a command without the new value asks for it',()=>{
  const letter={title:'Letter',body:'Dear Ruth,\n\nDana Levi brings the key on March 3. The rent is $85.\n\nBest wishes,\n[Your name]'},letterHe={title:'מכתב',body:'רות היקרה,\n\nדנה לוי תביא את המפתח ב-3 במרץ.\n\nבברכה,\n[השם שלך]'}
  for(const [request,answer] of [['Replace Dana Levi','the new name'],['Change Dana.','the new name'],['Change March 3','the new date'],['Replace $85','the new amount']]){
    const result=ask(request,letter)
    assert.equal(result.doc,undefined);assert.ok(result.content.startsWith('I did not change anything, because you did not say '+answer),request)
  }
  for(const [request,answer] of [['תשנה את דנה לוי','השם החדש'],['תחליף את דנה','השם החדש'],['תתקן את דנה לוי','השם החדש'],['תשנה את 3 במרץ','התאריך החדש']]){
    const result=ask(request,letterHe)
    assert.equal(result.doc,undefined);assert.ok(result.content.startsWith('לא שיניתי כלום, כי לא כתבתם מה '+answer),request)
  }
})

test('a mistake inside a quoted passage changes alone',()=>{
  const letter={title:'Letter',body:'Dear Ruth,\n\nThe red door is open all day. The party is on March 3 in the garden. Ask Dana Levi at 12 Hill Street.\n\nBest wishes,\nNoa'},letterHe={title:'מכתב',body:'רות היקרה,\n\nהדלת האדומה פתוחה כל היום. המסיבה היא ב-3 במרץ בגינה. שאלו את דנה לוי בגן "צעדים קטנים".\n\nבברכה,\nנועה'}
  const change=(doc,was,now)=>({...doc,body:doc.body.replace(was,()=>now)}).body
  for(const [request,was,now] of [
    ['It says "The party is on March 3 in the garden", it should be March 5.','March 3','March 5'],
    ['It says "The party is on March 3", but it is on March 5.','March 3','March 5'],
    ['It says "Ask Dana Levi", it should be Mia Cohen.','Dana Levi','Mia Cohen'],
    ['It says "in the garden", it should be the hall.','garden','hall'],
    ['It says "red door", it should be the blue door.','red door','blue door'],
    ['It says "The red door is open all day", it should say "The blue door is open all day".','red','blue'],
    ['Replace "red door" with "green gate"','red door','green gate']
  ])assert.equal(ask(request,letter).doc?.body,change(letter,was,now),request)
  for(const [request,was,now] of [
    ['כתוב "ב-3 במרץ בגינה", צריך להיות ב-5 במרץ','3 במרץ','5 במרץ'],
    ['במקום "ב-3 במרץ בגינה" צריך להיות "ב-5 במרץ בגינה"','3 במרץ','5 במרץ'],
    ['כתוב "שאלו את דנה לוי", צריך להיות מיה כהן','דנה לוי','מיה כהן'],
    ['הגן נקרא "קשת", לא "צעדים קטנים"','צעדים קטנים','קשת']
  ])assert.equal(ask(request,letterHe).doc?.body,change(letterHe,was,now),request)
  // The rest of the passage would be lost. The answer names the exact command, and the command works.
  const question=ask('Change "The red door is open all day" to closed.',letter)
  assert.equal(question.doc,undefined)
  const command=question.content.match(/Replace "[^"]+" with "[^"]+"/u)?.[0]
  assert.ok(command,question.content);assert.ok(ask(command,letter).doc)
})

test('copies of a line are cut and repetition on purpose is not',()=>{
  const ask=content=>[{role:'user',content}],line='- מכנסיים או מכנסיים קצרים או מכנסיים ארוכים'
  const list='## רשימת ציוד\n\n- דרכון וכרטיסי טיסה\n- מטען לטלפון\n- נעליים נוחות\n'
  const found=repetition(list+(line+'\n').repeat(46),ask('צור רשימת ציוד לסוף שבוע ברומא.'))
  assert.equal(found.broken&&found.stuck,true)
  assert.equal(found.text.split('\n').filter(text=>text===line).length,1)
  assert.match(found.text,/דרכון וכרטיסי טיסה[\s\S]*נעליים נוחות/u)
  // It is noticed after a few copies, long before the model stops by itself.
  assert.equal(stuckAnswer(list+(line+'\n').repeat(4),ask('צור רשימת ציוד לסוף שבוע ברומא.')),undefined)
  assert.ok(stuckAnswer(list+(line+'\n').repeat(6),ask('צור רשימת ציוד לסוף שבוע ברומא.')))
  // Recorded from a second try: the copies stand in one line.
  assert.equal(repetition('תיקים, מקלט, מקלט, חובה, מקלט, חובה, מקלט, חובה, מקלט, חובה.',ask('צור רשימת ציוד לסוף שבוע ברומא.')).broken,true)
  // One dish for most days of a menu
  const menu=['Sunday','Monday','Tuesday','Wednesday','Thursday'].map(day=>'**'+day+'**\n- Breakfast: toast with cheese\n- Lunch: rice with lentils\n- Dinner: tomato soup with bread').join('\n\n')
  assert.equal(repetition(menu,ask('Make a five-day menu for two.')).broken,true)
  assert.equal(repetition(menu,ask('Make a five-day menu with the same food every day.')),undefined)
  // Recorded from the packaged app: "for two people" is not "the same for both", and the sentences around the menu do not hide the copies.
  const salad='הכנה: סלט ירוק עם אגוזים',eggs='עיקרית: ביצים עם שמן זית',cake='קינוח: עוגת שוקולד עם חלב',rice='הכנה: אורז עם עדשים',soup='עיקרית: מרק עגבניות עם לחם'
  const dinners='הנה תפריט ארוחות ערב לחמישה ימים.\n\n'+[[salad,eggs],[salad,eggs],[rice,soup],[rice,soup],[salad,eggs]].map(([first,main],i)=>`יום ${i+1}: ערב ${'אבגדה'[i]} נעים\n${first}\n${main}\n${cake}`).join('\n')+'\n\nהמנות מתאימות לשני אנשים.\nאפשר להכין הכול בחצי שעה.\nאשמח להוסיף רשימת קניות.\nבתיאבון!'
  assert.equal(repetition(dinners,ask('תכין תפריט ארוחות ערב לחמישה ימים לשני אנשים.')).broken,true)
  assert.equal(repetition(dinners,ask('תכין תפריט ארוחות ערב לחמישה ימים, אותו דבר לשני הילדים.')),undefined)
  // A second try: only the day is another one.
  const garlic=Array.from({length:5},(_,i)=>`יום ${i+1}: שום שום  `).join('\n')
  assert.equal(repetition(garlic,ask('תכין תפריט ארוחות ערב לחמישה ימים לשני אנשים.')).broken,true)
  assert.equal(repetition(garlic,ask('תכין תפריט לחמישה ימים, כל יום אותה ארוחה.')),undefined)
  // Two of five dinners come back once, or three days are the same. That is a menu.
  const back=[1,2,3,2,1].map((n,i)=>`**יום ${i+1}: ערב**\n- **המנות**:\n  - מנה ${'אבג'[n]} ראשונה עם לחם\n  - מנה ${'אבג'[n]} שנייה עם אורז\n  - סלט ${'אבג'[n]} עם שמן זית\n- **הנחיות**: להכין ${'אבג'[n]} מראש`).join('\n\n')
  assert.equal(repetition(back,ask('תכין תפריט ארוחות ערב לחמישה ימים לשני אנשים.')),undefined)
  assert.equal(repetition('Monday: pasta with tomatoes\nTuesday: pasta with tomatoes\nWednesday: pasta with tomatoes\nThursday: fish with rice\nFriday: soup',ask('Make a five-day menu.')),undefined)
  // The same breakfast on every day is no fault.
  const week=Array.from({length:7},(_,i)=>`Day ${i+1}: plan ${'abcdefg'[i]} for the day\nBreakfast: oatmeal with fruit\nLunch: dish ${'abcdefg'[i]} with rice\nDinner: dish ${'hijklmn'[i]} with bread`).join('\n')
  assert.equal(repetition(week,ask('Make a menu for a week.')),undefined)
  // The same point directly below itself
  const twice=repetition('**Sunday**\n- Toast with cheese\n- Toast with cheese\n- Rice with lentils\n\n**Monday**\n- Tomato soup with bread',ask('Make a menu for two days.'))
  assert.equal(twice?.text,'**Sunday**\n- Toast with cheese\n- Rice with lentils\n\n**Monday**\n- Tomato soup with bread')
  assert.equal(repetition('1. Knit two\n2. Knit two\n3. Purl two',ask('Write the first row of a scarf.')),undefined)

  const chorus='Row, row, row your boat\nGently down the stream\n'
  for(const [request,text] of [
    ['Write a song about a boat.',(chorus+'Merrily, merrily\nLife is but a dream\n\n').repeat(6)],
    ['Make a sign-up form.','Name: ________\nPhone: ________\n\n'.repeat(8)],
    ['Make a table of the rooms.','| Room | Price |\n|---|---|\n'+'| Single | $80 |\n'.repeat(9)],
    ['Write a CSS grid with equal boxes.','```css\n'+'.box { margin: 4px }\n'.repeat(9)+'```'],
    ['Write a receipt for five coffees.','Coffee, large: $4\n'.repeat(5)],
    ['Make a true or false quiz with answers.',Array.from({length:8},(_,i)=>`${i+1}. Question number ${i+1} about the sea\nTrue`).join('\n')],
    ['Write "I will not be late." 100 times.','I will not be late.\n'.repeat(100)],
    ['Translate this:\nLa la la\nSing with me\nSing with me\nSing with me\nSing with me\nSing with me','La la la\n'+'שירו איתי\n'.repeat(5)],
    ['Explain the cha-cha to me.','The rhythm is:\nslow, slow, quick, quick, slow, slow, quick, quick\nKeep your knees soft.\nLook at your partner.'],
    ['Make a workout plan for the week.',['Monday','Wednesday','Friday'].map((day,i)=>`**${day}**\n- ${['Squats','Push-ups','Lunges'][i]}: 3 sets\n- Rest for 60 seconds\n- Cool down and stretch`).join('\n\n')]
  ])assert.ok(!repetition(text,ask(request))?.broken,request)

  assert.equal(usable('- מכנסיים קצרים','צור רשימת ציוד'),false)
  assert.equal(usable('- דרכון\n- מטען לטלפון','צור רשימת ציוד'),true)
  assert.equal(usable('צור רשימת ציוד לסוף שבוע ברומא','צור רשימת ציוד לסוף שבוע ברומא.'),false)
})
