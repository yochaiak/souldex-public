import {addressPattern,roads,sameValue,streetPattern,valuesIn,writtenLike,type Value,type ValueType} from './factValues'
import {addressLike,flat,occasion,plain,plan,readCorrections,says,unquoted,type Fact,type Known,type Side,type Wish} from './correctionRequest'
import {totalLine} from './discount'
import {alsoWord,familyName,firstName,ordinaryWord,otherWords} from './firstNames'
import {amountFor,ofChild} from './newValue'
import {capitals,distance,fold,fullName,groupWord,hebrewText,isPerson,isTitle,knownFirst,light,maybePeople,namedAfter,owners,peopleIn,personOf,placeWord,protectedRanges,rename,strangers,within,type Person,type Range} from './personName'
import {wordNames} from './wordName'
import {writingBlocks} from './writingFormat'

// Corrects one name or one fact in the selected document without the model. The
// text around it stays exactly as it was. If the document has no such place, or
// more than one that could be meant, nothing changes and the answer says why.

export type Doc={title:string,body:string}
type Edit=Range&{part:0|1,now:string}
type Place=Range&{part:0|1,text:string}
/** What a short reply chooses: every place, places of the list in the answer (-1 is the last one), or a value. */
type Pick={all?:true,yes?:true,at?:number[],text?:string}
const single=<T,>(list:T[],pick?:Pick)=>pick?.at?.length===1?list.at(pick.at[0]):undefined
type Answer={edits:Edit[],say:string,left?:string}|{refuse:string}

const parts=(doc:Doc)=>[doc.title,doc.body]
const escape=(text:string)=>text.replace(/[.*+?^${}()|[\]\\/]/gu,'\\$&')
// The short Hebrew words stand in a fixed order: "ומה" is possible, "המ" is not.
const joined='ו?(?:לכש|כש|מש|ש)?(?:[בלכ]|מ?ה?)',joins=new RegExp('^'+joined+'$','u')
/** "מר כספי" does not contain "ר כספי", "מיכל" not "יכל", and next to "המנורה" also "מנורה" is no "נורה". */
function ownLetter(before:string,[first,...more]:string[],text:string){
  if(!before||before.endsWith('-'))return false
  if(first.length<2)return true
  return [...before].some((_,cut)=>{
    const word=before.slice(cut)+first
    return isTitle(word)||!!firstName(word)||familyName(word)||!more.length&&otherWords.has(word)||[...text.matchAll(new RegExp('(?<![א-ת])([ולבמכשה]{1,3})'+escape(word)+'(?![א-ת])','gu'))].some(m=>joins.test(m[1])&&!joins.test(m[1]+before.slice(cut)))
  })
}
/** Every place with exactly this wording, also after the short Hebrew words that are written together with it. */
function find(phrase:string,doc:Doc):Place[]{
  const list=fold(phrase).split(/\s+/u),words=list.map(escape).join('\\s+'),number=/^\d/u.test(phrase),all=fold(parts(doc).join('\n'))
  const pattern=new RegExp('(?<![\\p{L}\\p{N}_@/]'+(number?'|\\d[.,:/-]':'')+')'+(hebrewText(phrase)&&!number?'('+joined+'-?)':'()')+words+
    "(?![\\p{L}\\p{N}_@]|[-/][\\p{L}\\p{N}]|[.,:]\\d|'(?!s(?!\\p{L}))\\p{L})",'gu')
  return parts(doc).flatMap((text,part)=>{
    const safe=protectedRanges(text)
    return [...fold(text).matchAll(pattern)].filter(m=>!ownLetter(m[1],list,all)).map(m=>({part:part as 0|1,start:m.index+m[1].length,end:m.index+m[0].length,text:text.slice(m.index+m[1].length,m.index+m[0].length)})).filter(place=>!within(place,safe))
  })
}
function sentenceStart(text:string,at:number){return /(?:^|[.!?:]\s+|\n[\s>*#-]*|\|\s*)(?:\*\*|["'“])?$/u.test(text.slice(0,at))}
/** Does the document write this phrase like a name? */
const knownIn=(doc:Doc):Known=>Object.assign(whoIn(doc),{names:()=>wordNames(doc.title+'\n'+doc.body)})
const whoIn=(doc:Doc):Known=>(phrase,alone)=>{
  const places=find(phrase,doc).filter(place=>!alone||!/[א-ת]-?$/u.test(parts(doc)[place.part].slice(0,place.start)))
  if(!places.length)return
  if(/^\p{L}+ \p{L}/u.test(phrase)&&firstName(phrase.split(' ')[0])){
    const who=personOf(phrase)
    if(places.some(place=>/(?:^|[\s>*(])(?:dear|hi|hello|hey|mr|mrs|ms|miss|dr|prof)\.?\s+$|(?:^|\n)[\s>*]*(?:to|from):[\s*]*$/iu.test(parts(doc)[place.part].slice(0,place.start)))||
      who?.given.length&&who.family.length&&rename(parts(doc),who,who).some((result,part)=>result.changes.some(change=>!fold(parts(doc)[part].slice(change.start,change.end)).includes(' '))))return 'person'
  }
  if(hebrewText(phrase))return knownFirst(phrase.split(' ')[0])||isTitle(phrase.split(' ')[0])||places.some(place=>/["“״]/u.test(parts(doc)[place.part][place.start-1]??''))?'name':places.every(place=>/(?:^|[^א-ת])[ובלמהשכ]{0,3}(?:רחוב|רח'|שדרות|שד'|סמטת|כיכר)\s+$/u.test(parts(doc)[place.part].slice(0,place.start)))?'street':'words'
  return places.some(place=>place.part===1&&place.text.split(/\s+/u).every(word=>/^(?:\p{Lu}|\d)/u.test(word)||/^(?:of|the|de|van|von|and|&)$/iu.test(word))&&
    (/\s/u.test(place.text)||!sentenceStart(doc.body,place.start)))?'name':'words'
}

/** The sentence, list item or table row around a place. */
function around(text:string,at:Range){
  const from=text.lastIndexOf('\n',at.start-1)+1,end=text.indexOf('\n',at.end),line=text.slice(from,end<0?undefined:end)
  if(line.trim().startsWith('|'))return line
  let start=0,stop=line.length
  for(const mark of line.matchAll(/(?<!(?:^|[\s(])(?:mr|mrs|ms|dr|prof|st|no|\p{L}))[.!?]["”)*]*\s+/giu)){
    if(from+mark.index+mark[0].length<=at.start)start=mark.index+mark[0].length
    else if(from+mark.index>=at.end){stop=mark.index+1;break}
  }
  return line.slice(start,stop)
}
const visible=(text:string)=>text.replace(/^[\s>]*(?:#{1,6}|[-*+]|\d+\.)\s+/u,'').replace(/\*\*|__|`|\\(?=[^\p{L}\p{N}\s])/gu,'').replace(/^\s*\||\|\s*$/gu,'').replace(/\s*\|\s*/gu,', ').replace(/\s+/gu,' ').trim()
/** A place as it is shown in the answer, not longer than one line. */
function shown(text:string,at:Range){
  const line=visible(around(text,at)),value=visible(text.slice(at.start,at.end)),middle=line.indexOf(value)
  if(line.length<=90)return line
  const from=Math.max(0,Math.min(middle-35,line.length-85)),start=from?line.indexOf(' ',from)+1:0,stop=start+85>=line.length?line.length:line.lastIndexOf(' ',start+85)
  return (start?'… ':'')+line.slice(start,Math.max(stop,middle+value.length))+(stop<line.length?' …':'')
}

const stem=(word:string)=>hebrewText(word)?word.replace(/^[ושכ]?[הבלמ]{0,2}(?=[א-ת]{3,}$)/u,'').replace(/(?<=[א-ת]{3})(?:ים|ות|ה|ת|י)$/u,''):word.replace(/'s$/u,'').replace(/(?<=\p{L}{3})(?:ing|ed|es|s|e)$/u,'')
const calendar=/^(?:dates?|days?|times?|hours?|weeks?|months?|years?|o'clock|[ולבמהשכ]{0,2}(?:יום|ימים|שעה|שעות|תאריך|שבוע|חודש|שנה|שנים))$/u
const topics=(text:string)=>(fold(text).match(/\p{L}[\p{L}'"]{2,}/gu)??[]).filter(word=>!light.has(word)&&!isTitle(word)&&!calendar.test(word)).map(stem)
const shares=(a:string[],b:string[])=>a.some(x=>b.some(y=>x===y||x.length>3&&y.length>3&&(x.startsWith(y)||y.startsWith(x))))
// "I need it by Monday, not Tuesday." is about the work and not about the text.
const errand=/\b(?:(?:i|we) (?:need|want|would like|must have) (?:it|this|that|them|the)|(?:send|give|finish|deliver|print|show|remind|bring|email|mail) (?:it|this|that|me|them|him|her|us)|remind)\b|(?<![א-ת])(?:אני|אנחנו) (?:צריכה?|צריך|רוצה|רוצים|צריכים) (?:את|אותו|אותה)|(?<![א-ת])(?:תשלח|תשלחי|תזכיר|תזכירי|תדפיס|תדפיסי|תסיים|תביא|תביאי)(?![א-ת])/iu

const names:Record<Fact,[string,string,string,string]>={
  phone:['phone number','phone numbers','מספר טלפון','מספרי טלפון'],email:['email address','email addresses','כתובת מייל','כתובות מייל'],address:['address','addresses','כתובת','כתובות'],name:['name','names','שם','שמות'],
  date:['date','dates','תאריך','תאריכים'],time:['time','times','שעה','שעות'],day:['weekday','weekdays','יום בשבוע','ימים בשבוע'],month:['month','months','חודש','חודשים'],money:['amount','amounts','סכום','סכומים'],percent:['percentage','percentages','אחוז','אחוזים'],number:['number','numbers','מספר','מספרים']}

function answers(he:boolean,said:string[]=[]){
  const t=(en:string,hebrew:string)=>he?hebrew:en,q=(text:string)=>he?'"'+text+'"':'“'+text+'”'
  const list=(items:string[],or=false)=>items.length<2?items[0]??'':items.slice(0,-1).join(', ')+t(or?' or ':' and ',or?' או ':/^["א-ת]/u.test(items.at(-1)!)?' ו':' ו-')+items.at(-1)
  const nothing=t('I did not change anything',"לא שיניתי כלום")
  const example=(now:string,was:string)=>q(he||hebrewText(was+now)?now+' במקום '+was:now+' instead of '+was)
  const exact=(now:string,was:string)=>he||hebrewText(was+now)?'תחליף את "'+was+'" ב"'+now+'"':'Replace "'+was+'" with "'+now+'"'
  // With numbers, so that "only 2" can answer it.
  const bullets=(rows:string[])=>'\n\n'+rows.map((row,i)=>i+1+'. '+row).join('\n')+'\n\n'
  return {t,q,list,nothing,example,exact,bullets,said}
}
type Say=ReturnType<typeof answers>

function changedText(say:Say,was:string,now:string,edits:Edit[],after:Doc,forms:string[]=[]){
  const {t,q,list}=say,n=edits.length
  if(n===1){
    const place=edits[0],line=shown(parts(after)[place.part],{start:place.start,end:place.start+place.now.length})
    return t('I changed '+q(was)+' to '+q(now)+'.','שיניתי את '+q(was)+' ל'+q(now)+'.')+(line!==now&&line.length>now.length+2?t(' It now says: '+q(line)+'.',' עכשיו כתוב: '+q(line)+'.').replace(/([.!?])([”"])\.$/u,'$1$2'):'')
  }
  return t('I changed '+q(was)+' to '+q(now)+' in '+n+' places','שיניתי את '+q(was)+' ל'+q(now)+' ב-'+n+' מקומות')+
    (forms.length?t(', also where only '+list(forms.map(q),true)+' stood',', גם במקומות שבהם היה כתוב רק '+list(forms.map(q),true)):'')+'.'
}

/** "Dana Levy" for "Dana Levi" */
function similar(name:string,doc:Doc){
  const key=fold(name),size=key.split(' ').length,words=[...new Set(parts(doc).flatMap(text=>{
    const all=visible(text.replace(/\n/gu,' ')).match(/[\p{L}\p{N}'’"״-]+/gu)??[]
    return all.map((_,i)=>all.slice(i,i+size).join(' '))
  }))]
  return key.length<4?undefined:words.find(word=>fold(word)!==key.replace(/\./gu,'')&&/^\p{Lu}|[א-ת]/u.test(word)&&distance(fold(word).replace(/'s$/u,''),key)<=(key.length>7?2:1))?.replace(/['’]s$/u,'')
}
function missing(was:string,now:string,doc:Doc,say:Say,known:string[]):Answer{
  const {t,q,list,nothing,example,exact}=say
  // "No pets" is in the letter, and nobody there is called No.
  if(find(was,doc).length)return {refuse:t(nothing+', because I did not find a person called '+q(was)+' in the document. To replace the words themselves, write: ',nothing+', כי לא מצאתי במסמך אדם בשם '+q(was)+'. כדי להחליף את המילים עצמן, כתבו: ')+exact(now,was)}
  const like=similar(was,doc),near=like&&fold(like)!==fold(now)?like:undefined
  if(near)return {refuse:t(nothing+', because '+q(was)+' is not in the document. It says '+q(near)+'. If you mean that, write: '+example(now,near)+'.',
    nothing+', כי '+q(was)+' לא מופיע במסמך. כתוב שם '+q(near)+'. אם לזה הכוונה, כתבו: '+example(now,near)+'.')}
  if(find(now,doc).length)return {refuse:t(nothing+'. The document already says '+q(now)+', and '+q(was)+' is not in it.',nothing+'. במסמך כבר כתוב '+q(now)+', ו'+q(was)+' לא מופיע בו.')}
  const others=known.filter(item=>fold(item)!==fold(was)).slice(0,4)
  return {refuse:t(nothing+', because '+q(was)+' is not in the document.',nothing+', כי '+q(was)+' לא מופיע במסמך.')+
    (others.length?t(' It has '+list(others.map(q))+'. To correct '+(others.length>1?'one of these':'it')+', write for example: '+example(now,others[0])+'.',(others.length>1?' מופיעים בו ':' מופיע בו ')+list(others.map(q))+'. כדי לתקן '+(others.length>1?'אחד מהם ':'')+'כתבו למשל: '+example(now,others[0])+'.'):'')}
}

const changedDoc=(doc:Doc,edits:Edit[]):Doc=>{
  const put=(part:0|1)=>edits.filter(edit=>edit.part===part).sort((a,b)=>b.start-a.start).reduce((text,edit)=>text.slice(0,edit.start)+edit.now+text.slice(edit.end),parts(doc)[part])
  return {title:put(0),body:put(1)}
}
/** Edits with their positions in the new text. */
function moved(edits:Edit[]){
  const shift=[0,0]
  return [...edits].sort((a,b)=>a.part-b.part||a.start-b.start).map(edit=>{
    const start=edit.start+shift[edit.part]
    shift[edit.part]+=edit.now.length-(edit.end-edit.start)
    return {...edit,start,end:start+edit.now.length}
  })
}
const done=(say:Say,was:string,now:string,edits:Edit[],doc:Doc,left='',forms:string[]=[]):Answer=>
  ({edits,say:changedText(say,was,now,moved(edits),changedDoc(doc,edits),forms),...(left?{left}:{})})

/** "12 Oak Street, apartment 7" also replaces the apartment that follows the old street. */
function withFlat(edits:Edit[],doc:Doc){
  for(const edit of edits)if(flat.test(edit.now)&&!flat.test(parts(doc)[edit.part].slice(edit.start,edit.end)))edit.end+=parts(doc)[edit.part].slice(edit.end).match(new RegExp('^(?:'+flat.source+')','iu'))?.[0].length??0
}
/** "12 garden street" gets the capital letters of "7 River Road". */
const likeStreet=(now:string,old:string)=>now===now.toLowerCase()&&/\p{Lu}/u.test(old)?now.replace(/(?<![\p{L}\p{N}'])(?!(?:apartment|apt|flat|unit|floor)(?!\p{L}))\p{Ll}(?=\p{L})/gu,letter=>letter.toUpperCase()):now
/** "River Road" stands for "7 River Road" when the new address has its own number. */
function withNumber(edits:Edit[],doc:Doc){
  const whole=addresses(doc)
  for(const edit of edits){
    const text=parts(doc)[edit.part],own=whole.find(item=>item.part===edit.part&&item.start<edit.end&&item.end>edit.start)
    if(own&&/^[\d\s,]*$/u.test(text.slice(own.start,Math.max(own.start,edit.start))+text.slice(Math.min(own.end,edit.end),own.end))){edit.start=Math.min(own.start,edit.start);edit.end=Math.max(own.end,edit.end)}
  }
}
/** "רחוב האלון 25" for "האלון 21" in "ברחוב האלון 21" */
function withStreet(edits:Edit[],doc:Doc){
  const kind=/^(?:רחוב|רח'|שדרות|שד'|דרך|סמטת|כיכר)\s+/u
  for(const edit of edits){
    const text=fold(parts(doc)[edit.part]),before=text.slice(0,edit.start).match(/(?:רחוב|רח')\s+$/u)?.[0]??'',own=fold(edit.now).match(kind)?.[0]??'',old=text.slice(edit.start,edit.end).match(kind)?.[0]??''
    if(before&&/^רח/u.test(own))edit.now=edit.now.slice(own.length)
    else if(before&&own)edit.start-=before.length
    else if(old&&!own)edit.start+=old.length
  }
}
function phrase(wish:Wish&{kind:'phrase'},doc:Doc,say:Say,pick?:Pick):Answer|undefined{
  const {t,q,list,nothing,example,exact}=say
  // "תשנה את מור לשירה": both are words as well, and "אורית מור" is somebody else.
  if(!wish.quoted&&!wish.all&&!wish.place&&hebrewText(wish.was)&&!/\s/u.test(wish.was)&&!/\s/u.test(wish.now)&&firstName(wish.was)&&firstName(wish.now)){
    const was=personOf(wish.was),now=personOf(wish.now)
    if(was&&now)return person({kind:'person',was,now,old:wish.was,sure:wish.sure,lead:wish.lead,...(wish.title?{title:true}:{}),...(wish.side?{side:wish.side}:{}),he:wish.he},doc,say,pick)
  }
  // "Noa, not Lake" next to "Dear Lake," and "the trip to the lake"
  if(!wish.quoted&&!wish.all&&!wish.place&&/^\p{Lu}\p{L}+$/u.test(wish.was)&&!hebrewText(wish.was)&&alsoWord(fold(wish.was))&&firstName(wish.now.split(' ')[0])){
    const now=personOf(wish.now)
    if(now)return person({kind:'person',was:{title:'',given:[wish.was],family:[]},now,old:wish.was,sure:wish.sure,lead:wish.lead,...(wish.title?{title:true}:{}),...(wish.side?{side:wish.side}:{}),he:wish.he},doc,say,pick)
  }
  // "למשפחת ברג" also stands as "ממשפחת ברג".
  if(!wish.quoted&&hebrewText(wish.was)&&/^[ולבמ][א-ת]{2,} /u.test(wish.was)&&wish.was[0]===wish.now[0]&&find(wish.was.slice(1),doc).length>find(wish.was,doc).length)wish={...wish,was:wish.was.slice(1),now:wish.now.slice(1)}
  const everyPlace=find(wish.was,doc).filter(place=>!wish.title||place.part===0)
  // "קוראים לו ויצמן, לא הרצל" is about a person and leaves "רחוב הרצל". So does "תחליף את כרמל ביובל" when Carmel Dagan stands in the letter.
  const ofPlace=!wish.quoted&&!wish.all&&hebrewText(wish.was)&&(/קוראים|נקרא|שמ[הו]|השם/u.test(wish.lead)||peopleIn(parts(doc)).some(name=>fold(name.split(' ')[0])===fold(wish.was)))?everyPlace.filter(place=>namedAfter.test(fold(parts(doc)[place.part].slice(0,place.start)).match(/(\S+)\s+$/u)?.[1]??'')):[]
  let places=ofPlace.length<everyPlace.length?everyPlace.filter(place=>!ofPlace.includes(place)):everyPlace
  const stayed=places.length<everyPlace.length?ofPlace:[],severalPlaces=():Answer=>({refuse:t(nothing+', because '+q(wish.was)+' stands in '+places.length+' places. If all of them should change, write: ',
    nothing+', כי '+q(wish.was)+' מופיע ב-'+places.length+' מקומות. אם צריך לשנות את כולם, כתבו: ')+exact(wish.now,wish.was)})
  const known=addressLike(wish.was)?addresses(doc).map(place=>place.text):[]
  if(wish.once&&places.length!==1)return
  // It says "the party is on March 3", it should be March 5.
  if(wish.inside){
    const pairs=[wish.inside],old=fold(wish.inside.was.text),only=places.map(place=>({part:place.part,start:place.start+fold(place.text).indexOf(old)}))
    return values({kind:'values',pairs,lead:places.length?'':wish.was,command:wish.sure&&places.length>0,...(places.length?{only}:{}),he:wish.he},doc,say)
  }
  if(!places.length)return wish.sure||wish.quoted||addressLike(wish.was)?missing(wish.was,wish.now,doc,say,!known.length&&/name|call|קוראים|שם|שמ[הו]/iu.test(wish.lead)?peopleIn(parts(doc)):known):undefined
  // "Change the garden to the hall" next to "Rose Garden" is about more than this word.
  if(!wish.quoted&&/^\p{Ll}+$/u.test(wish.was)&&placeWord.test(wish.was)&&places.some(place=>/^\p{Lu}/u.test(place.text)&&/\p{Lu}[\p{L}'’-]*\s$/u.test(parts(doc)[place.part].slice(0,place.start))))return
  // "It is for Samuel Rose, not Hope Street." next to "80 Hope Street"
  const road=/ (?:street|st|road|rd|avenue|ave|boulevard|lane|drive|way|court|place|square|terrace|row|close|crescent)\.?$/iu,housed=!wish.quoted&&!wish.all&&road.test(wish.was)&&!road.test(wish.now)&&firstName(wish.now.split(' ')[0])?places.filter(place=>/\d[a-z]?\s+$/iu.test(parts(doc)[place.part].slice(0,place.start))):[]
  if(housed.length&&housed.length<places.length)places=places.filter(place=>!housed.includes(place))
  else if(housed.length)wish={...wish,sure:false}
  if(!wish.sure){
    const words=light.has(fold(wish.now.split(' ')[0]))||personOf(wish.was)!==undefined&&!firstName(wish.now.split(' ')[0])
    return {refuse:t(nothing+', because I am not sure that the document should say '+q(wish.now)+' instead of '+q(wish.was)+'. If it should, write: ',nothing+', כי לא בטוח שבמסמך צריך להיות כתוב '+q(wish.now)+' במקום '+q(wish.was)+'. אם כן, כתבו: ')+
      (wish.quoted||words?exact(wish.now,wish.was):example(wish.now,wish.was)+'.')}
  }
  // In Hebrew ordinary words look like a name. Then only one place is certain.
  if(hebrewText(wish.was)&&!wish.quoted&&!wish.all&&!wish.named&&!wish.place&&places.length>1&&knownIn(doc)(wish.was)==='words'&&!addressLike(wish.was)&&!/^רחוב\s/u.test(wish.was)&&!(/\s/u.test(wish.was)&&groupWord.test(wish.was.split(' ')[0].replace(/^[ולבמ](?=[א-ת]{3})/u,letter=>groupWord.test(wish.was.split(' ')[0])?letter:''))))return {refuse:t(
    nothing+', because '+q(wish.was)+' stands in '+places.length+' places. If all of them should change, write: ',nothing+', כי '+q(wish.was)+' מופיע ב-'+places.length+' מקומות. אם צריך לשנות את כולם, כתבו: ')+exact(wish.now,wish.was)}
  // "Free, not $20" next to several prices of $20
  if(/\d/u.test(wish.was)&&!wish.quoted&&!wish.all&&places.length>1&&!addressLike(wish.was))return {refuse:t(
    nothing+', because '+q(wish.was)+' stands in '+places.length+' places. If all of them should change, write: ',nothing+', כי '+q(wish.was)+' מופיע ב-'+places.length+' מקומות. אם צריך לשנות את כולם, כתבו: ')+exact(wish.now,wish.was)}
  const half=wish.quoted||wish.all||wish.place&&!wish.side?undefined:oneSide(wish,wish.now,places.map(place=>({...place,now:wish.now})),[],doc,say,pick)
  if(half&&!('stays' in half))return half
  if(half)places=places.filter(place=>half.edits.some(edit=>edit.part===place.part&&edit.start===place.start))
  // "The party is in Chicago, not in Boston" next to "My sister lives in Boston"
  let still:Place[]=housed.length<everyPlace.length?housed:[]
  if(wish.place&&!wish.quoted&&!wish.all&&places.length>1){
    const about=topics(wish.lead),score=(place:Place)=>{const line=topics(around(parts(doc)[place.part],place));return about.filter(word=>shares([word],line)).length}
    const best=Math.max(...places.map(score)),main=best?places.filter(place=>score(place)===best):[]
    if(!main.length)return severalPlaces()
    still=places.filter(place=>!main.includes(place));places=main
  }
  // "It is Klein, not Adler." next to "Ruth Adler" and "Adler Consulting": the firm keeps its name.
  if(!wish.quoted&&!wish.all&&!wish.place&&/^\p{Lu}[\p{L}'’-]+$/u.test(wish.was)&&!hebrewText(wish.was)){
    const line=(place:Place)=>parts(doc)[place.part],ofPerson=(place:Place)=>{const before=line(place).slice(0,place.start).match(/(\p{L}+)\.? $/u)?.[1];return !!before&&(isTitle(before)||firstName(before)==='name')},firm=(place:Place)=>!ofPerson(place)&&/^ \p{Lu}[\p{L}'’&-]*/u.test(line(place).slice(place.end))&&!light.has(fold(line(place).slice(place.end).match(/^ ([\p{L}'’&-]+)/u)?.[1]??''))
    const firms=places.filter(firm)
    if(firms.length&&places.some(ofPerson)){still=firms;places=places.filter(place=>!firm(place))}
  }
  const edits=places.map(place=>({...place,now:/\p{Lu}{2}/u.test(place.text)&&place.text===place.text.toUpperCase()?wish.now.toUpperCase():
    /^\p{Lu}/u.test(place.text)&&/^\p{Ll}/u.test(wish.now)?wish.now[0].toUpperCase()+wish.now.slice(1):wish.now}))
  // "בהרצל 7, לא באלון 5" next to "רחוב האלון 5": Herzl has no article, "זית" has one, and of other words nobody knows it.
  if(hebrewText(wish.now)&&!wish.quoted&&addressLike(wish.was)&&addressLike(wish.now)&&!/^ה/u.test(wish.was)){
    const first=wish.now.split(' ')[0],bare=/^ה/u.test(first)||!!familyName(first)||firstName(first)==='name'||streetPeople.has(first)
    for(const edit of edits)if(/(?<![א-ת])[ולבמכש]{0,2}ה$/u.test(parts(doc)[edit.part].slice(0,edit.start))){
      if(streetNouns.has(first))continue
      if(!bare)return {refuse:nothing+', כי לא ברור לי איך כותבים את השם החדש, '+q('ה'+wish.now)+' או '+q(wish.now)+'. כתבו למשל: '+example('ה'+wish.now,'ה'+edit.text)+' או '+example(wish.now,'ה'+edit.text)+'.'}
      edit.start--
    }
  }
  // "the blue door" in place of "red door" brings its own article.
  const article=/^(?:an?|the|my|our|your|his|her|their) (?=\p{L})/iu
  if(!wish.letter&&article.test(wish.now)&&!article.test(wish.was))for(const edit of edits){
    const own=parts(doc)[edit.part].slice(0,edit.start).match(/(?<!\p{L})(?:an?|the|my|our|your|his|her|their) $/iu)?.[0]
    if(own){edit.start-=own.length;edit.now=/^\p{Lu}/u.test(own)?edit.now[0].toUpperCase()+edit.now.slice(1):edit.now}
  }
  // "Cedar Street instead of Maple" next to "Maple Street", "רחוב הזית במקום האלון" next to "ברחוב האלון"
  if(!wish.quoted&&/\s/u.test(wish.now))for(const edit of edits){
    const text=parts(doc)[edit.part],words=wish.now.split(' '),next=text.slice(edit.end).match(/^\s([\p{L}'’-]+)/u),before=text.slice(0,edit.start).match(/(?:^|[^\p{L}])(?:[ולבמכשה]{1,3}(?=[א-ת]{3}))?([\p{L}'’-]+)\s$/u)
    if(next&&fold(next[1])===fold(words.at(-1)!)&&fold(wish.was.split(' ').at(-1)!)!==fold(words.at(-1)!))edit.end+=next[0].length
    else if(before&&fold(before[1])===fold(words[0])&&fold(wish.was.split(' ')[0])!==fold(words[0]))edit.now=words.slice(1).join(' ')
  }
  if(addressLike(wish.now)&&!wish.quoted){
    if(!addressLike(wish.was))withNumber(edits,doc)
    for(const edit of edits)edit.now=likeStreet(edit.now,edit.text)
    withFlat(edits,doc);withStreet(edits,doc)
  }
  // "Little Steps" may also stand without "Kindergarten".
  const old=wish.was.split(' '),next=wish.now.split(' ')
  let same=0
  while(same<Math.min(old.length,next.length)-1&&fold(old.at(-1-same)!)===fold(next.at(-1-same)!))same++
  // "Rose" may stand alone after "Rose Hill".
  const short=same?old.slice(0,old.length-same).join(' '):old.length>1&&fold(old[0])!==fold(next[0])&&(firstName(old[0])||capitals(old)&&!light.has(fold(old[0]))||old.length===2&&hebrewText(old[0])&&familyName(old[1])&&!ordinaryWord(old[0]))?old[0]:'',after=changedDoc(doc,edits),alone=short.length>(same?3:hebrewText(short)&&!firstName(short)?2:1)&&!wish.quoted&&!/^\d/u.test(short),again=alone?find(short,after).filter(place=>/^[\p{Lu}א-ת]/u.test(place.text)):[]
  // "מגילה" is a scroll, or from Gila. The answer only names the place.
  const rest=again.length||!alone||same||!hebrewText(short)?again:matches(after,new RegExp('(?<![א-ת])ו?[למ]'+escape(short)+'(?![א-ת])','gu'),text=>text)
  if(still.length){
    const line=q(shown(parts(doc)[still[0].part],still[0]))
    return done(say,wish.was,wish.now,edits,doc,still.length===1?t(line+' still says '+wish.was+'. Write '+q('there too')+' to change it as well.','ב'+line+' עדיין כתוב '+wish.was+'. כדי לשנות גם שם כתבו '+q('גם שם')+'.'):
      t(wish.was+' still stands in '+still.length+' other places. Write '+q('everywhere')+' to change them as well.',wish.was+' עדיין מופיע בעוד '+still.length+' מקומות. כדי לשנות גם אותם כתבו '+q('בכל מקום')+'.'))
  }
  return done(say,wish.was,wish.now,edits,doc,half?.stays.length?asBefore(half.stays,say):stayed.length?t('I left this as it is: ','את זה השארתי כמו שהיה: ')+list([...new Set(stayed.map(place=>q(shown(parts(doc)[place.part],place))))].slice(0,3))+'.':rest.length?t(q(short)+' alone still stands here: '+q(shown(parts(after)[rest[0].part],rest[0]))+'.',(/\s/u.test(short)?'המילים '+q(short)+' לבדן עדיין כתובות כאן: ':'המילה '+q(short)+' לבדה עדיין כתובה כאן: ')+q(shown(parts(after)[rest[0].part],rest[0]))+'.'):'')
}

/** Somebody who already stands under the farewell */
const signedBy=(doc:Doc)=>{const line=visible(closingAt(doc.body)?.below[0]?.text??'').replace(/[,.]$/u,'').split(/\s+/u);return isPerson(line)}
const greeting=/^[\s>*_]*(?:dear|hi|hello|hey|good (?:morning|evening|afternoon)|to|שלום|היי|הי|לכבוד|אל|בוקר טוב|ערב טוב)[ ,:]+(?:(?!(?:it's|its|i|i'm|we|my|this|here|אני|אנחנו|שמי|כאן|זה|זאת|קוראים|מדברת?)(?!\p{L}))[\p{L}.'-]+,? ){0,5}ו?$/iu
/** Where the signature begins: "Kind regards,", or a name that stands alone in the last paragraph. */
function signatureAt(body:string){
  const close=closingAt(body)
  if(close)return close.start
  const end=body.trimEnd().length,from=body.lastIndexOf('\n',end-1)+1,last=visible(body.slice(from,end))
  return /\n[^\S\n]*\n$/u.test(body.slice(0,from))&&last.split(' ').length<5&&!/[.!?:]$|^\d/u.test(last)?from:undefined
}
/** "Dear Dana," is said to the reader, "Dana Levi" under the letter is the one who writes. */
function sideAt(doc:Doc,signature:number,place:Edit):Side|undefined{
  const text=parts(doc)[place.part]
  // "Maia's family" and "אמא של מאיה" name somebody else.
  if(/^['’]s(?!\p{L})/iu.test(text.slice(place.end))||/['’]s$/iu.test(text.slice(place.start,place.end))||/(?<![א-ת])(?:של|משפחת) $/u.test(text.slice(0,place.start)))return
  if(place.part===1&&place.start>=signature)return 'signer'
  const end=text.indexOf('\n',place.end),before=fold(text.slice(text.lastIndexOf('\n',place.start-1)+1,place.start)),after=fold(text.slice(place.end,end<0?undefined:end))
  if(/(?<!\p{L})(?:my name is|i am|i'm|this is|from|by|שמי|אני|כאן|מאת|קוראים לי|השם שלי(?: הוא)?):?[ *_]*(?:(?:mr|mrs|ms|dr|prof)\. )?$/iu.test(before)||/^,? (?:here|כאן|פה|מדברת?)(?!\p{L})/iu.test(after))return 'signer'
  if(place.part===0)return /(?:^|[^\p{L}])(?:to|for|dear|אל|לכבוד|עבור|בשביל)[ :]+(?:(?:mr|mrs|ms|dr|prof)\.? )?$|(?:^|[^א-ת])ל-?$/iu.test(before)&&/^\s*(?:$|[,:|(–—-])/u.test(after)?'reader':undefined
  // "Dear Ben and Dana,", "Hi Dana, how are you?", "לדנה היקרה,", and "שלום ברק," for somebody who is called so
  return !before.trim()&&/^שלום /u.test(text.slice(place.start,place.end))&&/^[\s*_]*[,:!]/u.test(after)||greeting.test(before)&&/^[\s*_]*(?:$|[,!:.\\]|(?:and|&)(?!\p{L})|ו[א-ת]|(?:ה?יקרה?|שלום)(?![א-ת]))/iu.test(after)||/^[\s>*_]*ל?$/u.test(before)&&/^ (?:ה?יקרה?|שלום)(?![א-ת])/u.test(after)||/^[\s>*_]*ל$/u.test(before)&&/^[\s*_,:]*$/u.test(after)?'reader':undefined
}
const asBefore=(rows:string[],{t,list}:Say)=>t(list(rows)+(rows.length>1?' are':' is')+' as before.',list(rows)+(rows.length>1?' נשארו':' נשאר')+' כמו שהיה.')
/** Nobody writes to himself: "Dear Dana," and "Dana Levi" under the letter are two people, and only one of them is meant. */
function oneSide(wish:{old?:string,was:unknown,side?:Side,he:boolean},next:string,sure:Edit[],maybe:Edit[],doc:Doc,say:Say,pick?:Pick):Answer|{edits:Edit[],left:Edit[],stays:string[]}|undefined{
  const {t,q,nothing,example,bullets}=say,signature=signatureAt(doc.body),old=wish.old??String(wish.was)
  if(signature===undefined)return
  const all=[...sure,...maybe],side=(place:Edit)=>sideAt(doc,signature,place),reader=all.find(place=>side(place)==='reader'),signer=(wish.side?all:sure).find(place=>side(place)==='signer'),row=(place:Edit)=>q(shown(parts(doc)[place.part],place))
  // "My name is Noa Cohen, not Dana Levi." above an empty signature signs the letter, and "Dear Dana Levi," stays.
  if(wish.side==='signer'&&reader&&!signer){
    const signed=signedBy(doc)?undefined:sign({kind:'sign',name:next,he:wish.he},doc,say)
    return signed&&'edits' in signed?{...signed,left:[signed.left,t(row(reader)+' is as before.',row(reader)+' נשאר כמו שהיה.')].filter(Boolean).join(' ')}:
      {refuse:t(nothing+', because '+q(old)+' only stands in the greeting: '+row(reader)+'. If it should change there, write: '+example(next,old)+'.',nothing+', כי '+q(old)+' מופיע רק בפנייה: '+row(reader)+'. אם צריך לשנות שם, כתבו: '+example(next,old)+'.')}
  }
  if(wish.side==='reader'&&signer&&!reader&&all.every(place=>side(place)==='signer'))
    return {refuse:t(nothing+', because '+q(old)+' only stands under the letter, as the name of the person who writes. If it should change there, write: '+example(next,old)+'.',nothing+', כי '+q(old)+' מופיע רק בחתימה, כשם של מי שכותב. אם צריך לשנות שם, כתבו: '+example(next,old)+'.')}
  if(!reader||!signer)return
  const meant=wish.side??(pick?.at?.length===1?(['reader','signer'] as const).at(pick.at[0]):undefined)
  if(!meant)return {refuse:t(nothing+', because '+q(old)+' stands in the greeting and also under the letter, and that should be two people:',nothing+', כי '+q(old)+' מופיע גם בפנייה וגם בחתימה, ואלה כנראה שני אנשים:')+bullets([row(reader),row(signer)])+
    t('Write '+q('both')+' or the number of the right place, for example '+q('1')+'.','כתבו '+q('את שניהם')+' או את המספר של המקום הנכון, למשל '+q('1')+'.')}
  const edits=[...all.filter(place=>side(place)===meant),...(meant==='reader'?sure.filter(place=>!side(place)):[])]
  return {edits,left:all.filter(place=>!side(place)&&!edits.includes(place)),stays:[...new Set(all.filter(place=>side(place)&&side(place)!==meant).map(place=>row(place)+(meant==='reader'?t(' under the letter',' מתחת למכתב'):'')))]}
}
function person(wish:Wish&{kind:'person'},doc:Doc,say:Say,pick?:Pick):Answer|undefined{
  const {t,q,list,nothing,example,bullets}=say,text=wish.title?[doc.title,'']:parts(doc),people=peopleIn(parts(doc))
  let {was,now}=wish
  // "Ms" is written "Ms." when the document does so.
  if(/^(?:mr|mrs|ms|dr|prof)$/iu.test(now.title)&&/(?<!\p{L})(?:mr|mrs|ms|dr|prof)\.\s/iu.test(parts(doc).join('\n')))now={...now,title:now.title+'.'}
  const next=fullName(now)
  // "Donovan" is the family name when the document only says "Ms. Donovan".
  if(!was.family.length&&was.given.length===1&&!was.title){
    const places=find(was.given[0],doc),titled=(place:Place)=>{const before=parts(doc)[place.part].slice(0,place.start).match(/(\S+)\s+$/u)?.[1].replace(/^[("“*]+/u,'')??'';return isTitle(before)||hebrewText(before)&&isTitle(before.replace(/^[ולבמש]{1,2}/u,''))}
    if(places.length&&places.every(titled)){was={title:'',given:[],family:was.given};if(!now.family.length)now={title:now.title,given:[],family:now.given}}
  }
  if(!was.family.length){
    // One name alone can be the first or the family name of somebody.
    const own=owners(text,was.given[0]),full=[...own.given.map(name=>({given:was.given,family:name.split(/\s+/u)})),...own.family.map(name=>({given:[name],family:was.given}))]
    const chosen=pick?.at?single(full,pick):pick?.text?full.find(one=>fold([...one.given,...one.family].join(' ')).includes(fold(pick.text!))):undefined
    // "Dana Levi's surname is Levy, not Levi."
    const about=full.filter(one=>shares(topics(wish.lead??''),[...one.given,...one.family].filter(name=>fold(name)!==fold(was.given[0])).map(name=>stem(fold(name)))))
    // "מוחמד, לא מור" next to "אורית מור" and "מור וקנין", "Ben, not Miles" next to "Hi Miles," and "Holly Miles": a first name is meant.
    // The surname is meant when the sentence says so or names Holly.
    const close=closingAt(doc.body),ofFamily=about.length>0||/(?:sur|last |family )name|שם (?:ה)?משפחה/iu.test(wish.lead??''),firstMeant=!ofFamily&&!own.given.length&&!now.family.length&&!now.title&&(!!firstName(now.given[0]??'')&&(!!firstName(was.given[0])||!familyName(now.given[0]??''))||!own.family.some(name=>firstName(name)))&&find(was.given[0],doc).some(place=>{
      const before=parts(doc)[place.part].slice(0,place.start).match(/(\S+) $/u)?.[1].replace(/^[("“*]+/u,'')??''
      // "Best wishes," is nobody.
      if(close&&place.part===1&&place.start>=close.start&&place.end<=close.end)return false
      // "היי שלום," in a letter that somebody corrects with "אריה, לא שלום"
      return /^[\p{Lu}א-ת]/u.test(place.text)&&(!light.has(fold(place.text))||/^(?:dear|hi|hello|hey|היי|הי|לכבוד)$/iu.test(before))&&!isTitle(before)&&!own.family.some(name=>fold(before).endsWith(fold(name)))
    })
    const one=chosen??(firstMeant?undefined:full.length===1?full[0]:about.length===1?about[0]:undefined)
    if(!one&&full.length>1&&!pick?.all&&!wish.all)return {refuse:t(nothing+', because '+q(wish.old)+' can be more than one person:',nothing+', כי '+q(wish.old)+' יכול להיות יותר מאדם אחד:')+bullets(full.map(item=>[...item.given,...item.family].join(' ')))+
      t('Write '+q(full.length>2?'all of them':'both')+' or the full name, for example: '+example(now.family.length?next:own.given.length?[...now.given,...full[0].family].join(' '):[...full[0].given,...now.given].join(' '),[...full[0].given,...full[0].family].join(' '))+'.',
        'כתבו '+q(full.length>2?'את כולם':'את שניהם')+' או את השם המלא, למשל: '+example(now.family.length?next:own.given.length?[...now.given,...full[0].family].join(' '):[...full[0].given,...now.given].join(' '),[...full[0].given,...full[0].family].join(' '))+'.')}
    // "הילה במקום שלום" next to "אחמד שלום" and "שלום גבע": a word that is also a greeting does not show who is called so.
    if(one&&!chosen&&!ofFamily&&!now.family.length&&light.has(fold(was.given[0]))&&own.family.includes(one.given.join(' ')))
      return {refuse:t(nothing+', because '+q(wish.old)+' can be a first name or a family name here. Write the full name, for example: ',nothing+', כי '+q(wish.old)+' יכול להיות כאן שם פרטי או שם משפחה. כתבו את השם המלא, למשל: ')+example([...one.given,...now.given].join(' '),[...one.given,...one.family].join(' '))+'.'}
    // "Change Samuel's name to Ortega" and "תשנה את השם של סמי לאוחנה" may mean only the family name.
    const word=now.given[0]??'',surname=!now.family.length&&!now.title&&now.given.length===1&&(!!wish.last||!firstName(word)&&(!!familyName(word)||!!wish.called))
    if(surname&&(one?own.given.includes(one.family.join(' ')):full.length<1&&(!!wish.last||!!firstName(was.given[0])))){
      const old=one?[...one.given,...one.family].join(' '):wish.old,meant=[...was.given,word].join(' ')
      return find(was.given[0],doc).length?{refuse:t(nothing+', because I am not sure what the whole new name is. If it is '+q(meant)+', write: '+example(meant,old)+'.',nothing+', כי לא ברור לי מה השם המלא החדש. אם הוא '+q(meant)+', כתבו: '+example(meant,old)+'.')}:missing(wish.old,next,doc,say,people)
    }
    if(one){
      const first=own.given.includes(one.family.join(' '))
      was={title:'',...one}
      if(!now.family.length)now=first?{title:now.title,given:now.given,family:one.family}:{title:now.title,given:one.given,family:now.given}
    }else if(full.length>1){
      const both=find(was.given[0],doc).filter(place=>!wish.title||place.part===0)
      return done(say,wish.old,next,both.map(place=>({...place,now:next})),doc)
    }else if(now.family.length)now={title:'',given:[next],family:[]}
  }else if(!was.given.length&&now.given.length){
    const own=owners(text,was.family.join(' '))
    if(own.family.length===1)was={...was,given:[own.family[0]]}
    // "Dana, not Ms. Donovan": nobody is called "Ms. Dana".
    const first=now.given.length===1&&!now.family.length&&!now.title&&!!firstName(now.given[0])&&!familyName(now.given[0]),whole=was.title&&!was.given.length&&first&&wish.sure?find(wish.old,doc).filter(place=>!wish.title||place.part===0):[]
    if(whole.length)return done(say,wish.old,next,whole.map(place=>({...place,now:next})),doc)
  }
  if(was.given.length&&was.family.length&&now.given.length&&!now.family.length&&!now.title){
    const kept=[...now.given,...was.family].join(' ')
    return find(wish.old,doc).length?{refuse:t(nothing+', because I only know the first name '+q(next)+'. If the family name stays, write: '+example(kept,wish.old)+'.',nothing+', כי אני יודע רק את השם הפרטי '+q(next)+'. אם שם המשפחה נשאר, כתבו: '+example(kept,wish.old)+'.')}:missing(wish.old,next,doc,say,people)
  }
  const found=rename(text,was,now,wish.loose)
  let edits=found.flatMap((result,part)=>result.changes.map(change=>({...change,part:part as 0|1}))).filter(edit=>text[edit.part].slice(edit.start,edit.end)!==edit.now)
  let left:Edit[]=found.flatMap((result,part)=>result.left.map(place=>({...place,part:part as 0|1})))
  // "אני חולה, לא דנה" signs nothing.
  const half=wish.all||pick?.all||!wish.sure?undefined:oneSide(wish,next,edits,left,doc,say,pick)
  if(half&&!('stays' in half))return half
  if(half){edits=half.edits;left=half.left}
  // "Noa Cohen, not Dana Levi" when the document only has "Dana Katz"
  if(!edits.length)found.forEach((result,part)=>left.push(...result.near.map(place=>({...place,part:part as 0|1}))))
  if(!edits.length){
    // "My name is Noa Levi, not Noa Cohen." The name belongs under the letter.
    if(!left.length&&/(?<!\p{L})(?:my (?:full |real )?name|i am|i'm|שמי|השם שלי|קוראים לי|אני)(?!\p{L})/iu.test(wish.lead??'')){
      const signed=signedBy(doc)?undefined:sign({kind:'sign',name:next,he:wish.he},doc,say)
      if(signed&&'edits' in signed)return signed
    }
    if(!left.length||similar(wish.old,doc))return missing(wish.old,next,doc,say,people)
    return {refuse:t(nothing+', because I am not sure that this place means '+wish.old+': '+q(shown(text[left[0].part],left[0]))+'. If it should change, write: ',nothing+', כי לא בטוח שהמקום הזה מתכוון ל'+wish.old+': '+q(shown(text[left[0].part],left[0]))+'. אם צריך לשנות אותו, כתבו: ').replace(/([.!?])([”"])\.(?= )/u,'$1$2')+
      say.exact(next,text[left[0].part].slice(left[0].start,left[0].end))}
  }
  if(!wish.sure){
    const way=!wish.cut&&(firstName(now.given[0]??'')||now.title||!hebrewText(next))?example(next,wish.old)+'.':say.exact(next,wish.old)
    return {refuse:t(nothing+', because I am not sure that the document should name '+q(next)+' instead of '+q(wish.old)+'. If it should, write: '+way,
      nothing+', כי לא בטוח שבמסמך צריך להיות כתוב '+q(next)+' במקום '+q(wish.old)+'. אם כן, כתבו: '+way)}
  }
  const standing=(edit:Edit)=>text[edit.part].slice(edit.start,edit.end).replace(/\s+/gu,' ').replace(/['’]$/u,'')
  const forms=[...new Set(edits.map(standing))].filter(form=>fold(form)!==fold(wish.old)&&fold(form)!==fold([...was.given,...was.family].join(' ')))
  const others=[...new Set(found.flatMap(result=>result.others))]
  // The answer shows the name as it stands in the document: "Dana Levi" for "dana levi".
  const typed=edits.map(standing).find(form=>fold(form)===fold(wish.old))??find(wish.old,doc)[0]?.text.replace(/\s+/gu,' ')
  const shape=typed??(edits.length===1||was.family.length&&was.given.length&&forms.length===1?standing(edits[0]):wish.old)
  const notes=[others.length?t(list(others.map(q))+(others.length>1?' are':' is')+' as before.',list(others.map(q))+(others.length>1?' נשארו':' נשאר')+' כמו שהיה.'):'',half?.stays.length?asBefore(half.stays,say):'']
  const key=fold(was.given[0]??was.family[0]??''),linked=key.length>2&&/^[a-z]/u.test(key)?doc.body.match(new RegExp('[^\\s<>()\\[\\]]*'+escape(key)+'[^\\s<>()\\[\\]]*@[^\\s<>()\\[\\]]+[^\\s<>()\\[\\].,;:]','iu'))?.[0]:undefined
  if(linked)notes.push(t('The email address '+linked+' is as before.','כתובת המייל '+linked+' נשארה כמו שהייתה.'))
  // "דנה היקרה" does not fit "דני". Nobody can know it for every name, so the answer only points to it.
  const dear=hebrewText(next)&&/[הת]$/u.test(was.given[0]??'')!==/[הת]$/u.test(now.given[0]??'')?edits.map(edit=>text[edit.part].slice(edit.end).match(/^ (ה?יקרה?)(?![א-ת])/u)?.[1]).find(Boolean):undefined
  if(dear)notes.push('כדאי לבדוק גם את המילה '+q(dear)+', היא נשארה כמו שהייתה.')
  // The places that stay are named, so that nobody has to look for them.
  const row=(place:Edit)=>q(shown(text[place.part],place)),lines=[...new Set(left.map(row))]
  const also=pick?.all?left:pick?.at?left.filter(place=>pick.at!.some(at=>lines.at(at)===row(place))):[]
  if(also.length){
    const every=[...edits,...also],after=parts(changedDoc(doc,every)),starts=new Set(also.map(place=>place.part+':'+place.start))
    const now=[...new Set([...every].sort((a,b)=>a.part-b.part||a.start-b.start).map((edit,i)=>starts.has(edit.part+':'+edit.start)?shown(after[edit.part],moved(every)[i]):'').filter(Boolean))]
    if(also.length<left.length)notes.push(t('The other places are as before.','המקומות האחרים נשארו כמו שהיו.'))
    return {edits:every,say:t('I changed '+q(shape)+' to '+q(next)+' there too.','שיניתי את '+q(shape)+' ל'+q(next)+' גם שם.')+(now.length===1?t(' It now says: '+q(now[0])+'.',' עכשיו כתוב: '+q(now[0])+'.').replace(/([.!?])([”"])\.$/u,'$1$2'):''),left:notes.filter(Boolean).join(' ')}
  }
  if(lines.length===1)notes.push(t('I left this as it is, because it may mean something else: '+lines[0]+'. Write '+q('there too')+' to change it as well.','את זה השארתי, כי אולי הכוונה למשהו אחר: '+lines[0]+'. כדי לשנות גם שם כתבו '+q('גם שם')+'.'))
  else if(lines.length)notes.push(t('I left these places as they are, because they may mean something else:','את המקומות האלה השארתי, כי אולי הכוונה למשהו אחר:')+bullets(lines.slice(0,6))+(lines.length>6?t('There are '+(lines.length-6)+' more.','ויש עוד '+(lines.length-6)+'.'):
    t('Write '+q('there too')+' to change all of them, or for example '+q('only 1')+'.','כדי לשנות גם שם כתבו '+q('גם שם')+', ולשינוי במקום אחד כתבו למשל '+q('רק 1')+'.')))
  return done(say,shape,typed||standing(edits[0])!==shape?next:edits[0].now,edits,doc,notes.filter(Boolean).join(' '),typed||shape===wish.old?forms:[])
}

type Found=Value&{part:0|1,line:string}
/** A place with the value that belongs there. */
type To=Found&{to:Value}
/** "At 3:00, not at 4:00" next to "16:00" means 15:00. */
function nearest(now:Value,was:Value,place:Value):Value{
  if(now.type!=='time'||now.half||place.type!=='time'||now.minutes!>=780)return now
  // "At 7:00, not at 19:30" and "Change the time to 07:00" mean the morning.
  if(!was.half&&was.minutes===place.minutes&&was.minutes!>=780||/^0/u.test(now.text)&&!/^0/u.test(was.text))return {...now,half:true}
  if(!was.half&&was.minutes===place.minutes)return now
  const minutes=[now.minutes!%720,now.minutes!%720+720].sort((a,b)=>Math.abs(a-place.minutes!)-Math.abs(b-place.minutes!))[0]
  return {...now,minutes,key:String(minutes),half:true}
}
/** "apartment" for "apartment 6", and an empty text for the number of a house */
function label(text:string,at:Range){
  const word=text.slice(0,at.start).match(/(?<!\p{L})((?:apartment|apt|flat|unit|room|floor|suite|space|spot|invoice|order|bus|line|gate|page|chapter|section|step|bin|class|grade|number|no|nr|entrance|platform|week|day|lesson|part|version|table|seat|exercise|question|level|group|[בלמהו]{0,2}(?:שבוע|יום|שיעור|חלק|שולחן|מושב|תרגיל|שאלה|רמה|קבוצה|דירה|קומה|חדר|כניסה|חניה|חשבונית|הזמנה|קו|שער|עמוד|פרק|סעיף|שלב|פח|כיתה|מספר|מס|רציף))\.?'?)[\s#:]*$/iu)?.[1]
  return word??(addresses({title:'',body:text}).some(place=>place.start<=at.start&&place.end>=at.end)?'':undefined)
}
const allValues=(doc:Doc):Found[]=>parts(doc).flatMap((text,part)=>valuesIn(text).map(value=>({...value,part:part as 0|1,line:around(text,value)})))
/** "on the 9th": a day whose month the document does not say */
const ordinals=(doc:Doc,dates:Found[]):Found[]=>parts(doc).flatMap((text,part)=>[...text.matchAll(/(?<![\p{L}\d.,:/-])(\d{1,2})(?:st|nd|rd|th)(?!\p{L})/giu)].map(m=>({type:'date' as const,start:m.index,end:m.index+m[0].length,text:m[0],day:Number(m[1]),key:'?/'+Number(m[1]),part:part as 0|1,line:around(text,{start:m.index,end:m.index+m[0].length})}))
  .filter(value=>!dates.some(date=>date.part===value.part&&date.start<value.end&&date.end>value.start)))
const hour=(value:Value)=>value.type==='number'&&!value.unit&&Number(value.key)>=1&&Number(value.key)<=12&&Number.isInteger(Number(value.key))
const meets=/\b(?:start|begin|meet|open|close|end|finish|leave|arrive|come|happen|take place)|מתחיל|נפגש|פותח|נפתח|פתוח|סוגר|סגור|נסגר|מסתיי|נגמר|יוצא|מגיע|(?<![א-ת])(?:בא|באים|באה)(?![א-ת])/iu
/** "At three, not at four" next to "16:00" */
const clock=(value:Value):Value=>({type:'time',start:0,end:0,text:value.text,key:String(Number(value.key)*60),minutes:Number(value.key)*60,half:false})
const article=(text:string,edit:Edit):Edit=>{
  const before=text.slice(0,edit.start).match(/(?<!\p{L})(a|an)(?= $)/iu)
  if(!before)return edit
  const vowel=/^(?:8|11(?!\d)|18(?!\d)|eight|eleven|one hour)/iu.test(edit.now),word=vowel?'an':'a',like=/^A/u.test(before[1])?word[0].toUpperCase()+word.slice(1):word
  return before[1].toLowerCase()===word?edit:{...edit,start:before.index!,now:like+' '+edit.now}
}

/** "I am free on Wednesday, not Thursday" next to "Thursday: workshop with Olivia", which says nothing about me */
const elsewhere=(lead:string,places:Found[])=>/^(?:i|we|אני|אנחנו)(?!\p{L})/iu.test(lead)&&!places.some(place=>/(?<!\p{L})(?:i|i'm|me|my|we|us|our)(?!\p{L})|(?<![א-ת])(?:אני|אנחנו|לי|לנו|אליי|אלינו|שלי|שלנו|אותי|אותנו|[אנ][א-ת]{3,}|פנויה?|פנויים|זמינה?|זמינים)(?![א-ת])/iu.test(fold(place.line)))
const discounted=/(?<!\p{L})(?:discount|rebate|הנחה|הנחת)(?!\p{L})/iu
function values(wish:Wish&{kind:'values'},doc:Doc,say:Say,pick?:Pick):Answer|undefined{
  const {t,q,list,nothing,example,bullets}=say,all=allValues(doc).filter(value=>!wish.title||value.part===0)
  const text=(value:Value)=>value.type==='day'&&hebrewText(value.text)&&value.text.length>2&&value.text!=='שבת'&&!/^יום /u.test(value.text)?'יום '+value.text:value.type==='number'&&value.unit&&!light.has(fold(value.unit))&&!/\d{4}/u.test(value.text)?value.text+' '+value.unit:value.text
  if(errand.test(wish.lead)&&!wish.command)return
  const chosen:{was:Value,now:Value,places:To[],others:To[],dropped?:To[]}[]=[]
  const said=topics(wish.lead+' '+(wish.rest??''))
  let sureLabel=false
  for(const {was,now} of wish.pairs){
    let dropped:To[]=[]
    let same:To[]=all.filter(value=>sameValue(was,value)).map(value=>({...value,to:now.type==='time'?nearest(now,was,value):now.type==='date'&&now.month===undefined?{...now,month:value.month,key:value.key.startsWith('n')?'n'+now.day+'/'+value.month:value.month+'/'+now.day}:now}))
    if(was.type==='date'&&was.month===undefined&&now.type==='date'){
      const day=(value:Found):To=>({...value,to:value.type==='date'?{...now,month:undefined,key:'?/'+now.day,text:writtenLike(now,value)}:{...now,type:'number' as const,key:String(now.day),text:String(now.day)}})
      if(/\p{L}/u.test(was.text))same=same.concat(ordinals(doc,all).filter(value=>value.day===was.day).map(day))
      // "ה-3" is the third of a month or three of something.
      else if(!same.length&&all.some(value=>value.type==='number'&&value.key===String(was.day))){
        if(now.month!==undefined)return
        same=all.filter(value=>value.type==='number'&&value.key===String(was.day)).map(day)
      }
    }
    // "9 children, not 8" next to "gate 8"
    if(was.type==='number'&&was.unit)same=same.some(value=>value.unit)?same.filter(value=>value.unit):same.filter(value=>value.type==='number'&&label(parts(doc)[value.part],value)===undefined)
    // "August 15 instead of the 1st" next to August 1 and September 1
    if(now.type==='date'&&now.month!==undefined&&same.some(value=>value.month===now.month))same=same.filter(value=>value.month===now.month)
    // "It was 2024, not 2025" next to "June 2025"
    if(/^(?:19|20)\d\d$/u.test(was.text)&&was.type==='number')same=same.concat(all.filter(value=>value.year===was.text).map(value=>{
      const start=value.start+value.text.lastIndexOf(was.text)
      return {...value,type:'number' as const,start,end:start+4,text:was.text,key:was.text,amount:was.text,unit:undefined,to:now}
    }))
    // "In July, not June" next to "June 21": the day stays.
    if(was.type==='month'&&now.type==='month'&&was.month!==undefined&&now.month!==undefined){
      const from=was.month,to=now.month,dates=all.filter(value=>value.type==='date'&&value.day!==undefined&&value.month===(value.key.startsWith('n')?from+1:from))
      if(dates.some(value=>value.day!>[31,29,31,30,31,30,31,31,30,31,30,31][to]))return
      same=same.concat(dates.map(value=>{const next=value.key.startsWith('n')?to+1:to;return {...value,to:{...now,type:'date' as const,day:value.day,month:next,key:value.key.startsWith('n')?'n'+value.day+'/'+next:next+'/'+value.day}}}))
    }
    // "After seven, not six" next to "18:00". Without "after" a six can also be a number.
    const timely=wish.clock||wish.at||was.type==='time'||wish.command||!!pick||/^(?:(?:it|that|this)(?:'s| is| was| should be)?|זה|זו|זאת)?$/iu.test(fold(wish.lead))||meets.test(wish.lead)
    if(timely&&(hour(was)||was.type==='time')&&(hour(now)||now.type==='time')){
      const from=hour(was)?clock(was):was,to=hour(now)?clock(now):now
      const times=hour(was)||!same.length?all.filter(value=>value.type==='time'&&value.minutes!%720===from.minutes!%720&&(hour(was)||hour(now)||!from.half)).map(value=>({...value,to:nearest(to,from,value)})):[]
      if(wish.clock&&hour(was)){
        // "We end at five" and "from 9 to 5" say the hour like any other number.
        const hours=same.filter(value=>/(?<!\p{L})(?:at|by|until|till|from|to|before|after|around|לפני|אחרי|[בלמ]?שעה|עד)\s+$|(?<!\p{L})[בלמ]-?$/iu.test(parts(doc)[value.part].slice(0,value.start)))
        if(same.length&&!times.length&&!hours.length)return
        same=times.length?times:hours
      }else same=same.concat(times)
    }
    // "Swap the 19 for a 29" means the day in "December 19" when it stands in one date and nowhere else.
    if(timely&&was.type==='number'&&now.type==='number'&&!was.unit&&!now.unit&&!same.length&&[was,now].every(value=>/^\d{1,2}$/u.test(value.text)&&Number(value.text)>0&&Number(value.text)<32)){
      const days=all.filter(value=>value.type==='date'&&value.day===Number(was.text)&&value.month!==undefined)
      if(new Set(days.map(value=>value.key)).size===1)same=days.map(value=>({...value,to:{...now,type:'date' as const,day:Number(now.text),month:value.month,key:value.key.replace(/\d+$/u,String(Number(now.text)))}}))
    }
    // "There are seven of us, not six" does not mean "apartment 6".
    if(was.type==='number'&&!was.unit&&!wish.command&&!pick){
      const next=wish.label&&fold(wish.label),beside=(value:Found)=>!!next&&[next,next.replace(/^[ובלמה]{1,2}(?=[א-ת]{2})/u,'')].some(word=>new RegExp('(?<!\\p{L})[ובלמה]{0,2}'+escape(word)+'[\\s#:]+$','u').test(fold(parts(doc)[value.part].slice(0,value.start))))
      const labels=same.map(value=>value.type==='number'?label(parts(doc)[value.part],value):undefined),direct=same.filter(beside),named=direct.length?direct:same.filter((_,i)=>labels[i]&&shares(said,topics(labels[i]!)))
      sureLabel||=direct.length>0
      if(same.length&&!named.length&&labels.every(word=>word!==undefined)){
        const one=(labels[0]+' '+same[0].text).trim(),next=(labels[0]+' '+now.text).trim()
        return {refuse:t(nothing+', because I am not sure that '+q(one)+' in the document is meant. If it should say '+q(next)+', write: '+example(next,one)+'.',nothing+', כי לא בטוח שהכוונה ל'+q(one)+' שבמסמך. אם צריך להיות כתוב '+q(next)+', כתבו: '+example(next,one)+'.')}
      }
      // "The rent is 1300, not 1200" next to "transfer the $1,200": the answer names the second amount.
      if(named.length){dropped=same.filter(place=>place.type==='money'&&!named.includes(place)&&named[0].type==='money');same=named}
    }
    if(topics(wish.rest??'').length&&same.length){
      same=same.filter(value=>shares(topics(wish.rest!),topics(value.line)))
      if(!same.length)return
    }
    if(!same.length){
      // "Half past three" is a time that this program does not read.
      if(was.type==='time'&&/(?<!\p{L})(?:half|quarter) (?:past|to|after)(?!\p{L})|וחצי|ורבע|(?<![א-ת])רבע ל/iu.test(parts(doc).join('\n')))return
      if(all.some(value=>sameValue(now,value)||now.type==='month'&&value.type==='date'&&value.month===(value.key.startsWith('n')?now.month!+1:now.month)))return {refuse:t(nothing+'. The document already says '+q(text(now))+', and '+q(text(was))+' is not in it.',nothing+'. במסמך כבר כתוב '+q(text(now))+', ו'+q(text(was))+' לא מופיע בו.')}
      const type=was.type as ValueType,others=[...new Set(all.filter(value=>value.type===type&&(type!=='number'||fold(value.unit??'')===fold(was.unit??''))).map(text))]
      // "7.10" stands there as a date, and "12" in "12,50 €". That it is not in the document would be wrong.
      const known=/^\d+$/u.test(was.text)&&(was.unit||all.some(value=>value.type==='number'&&value.key===was.key)),there=known?undefined:parts(doc).flatMap((body,part)=>{const at=body.search(new RegExp('(?<![\\p{L}\\p{N}]|\\d[.,:])'+escape(was.text)+'(?![.:]\\d|,\\d{3})(?=$|[^\\p{L}\\p{N}]|[ap]\\.?m(?!\\p{L}))','iu'));return at<0?[]:[{part,start:at,end:at+was.text.length}]})[0]
      if(there)return {refuse:t(nothing+', because I am not sure that this place means '+q(was.text)+': '+q(shown(parts(doc)[there.part],there))+'. If it should change, write: ',nothing+', כי לא בטוח שהמקום הזה מתכוון ל'+q(was.text)+': '+q(shown(parts(doc)[there.part],there))+'. אם צריך לשנות אותו, כתבו: ').replace(/([.!?])([”"])\.(?= )/u,'$1$2')+say.exact(now.text,was.text)}
      if(type==='number'&&!others.length&&!wish.command)return
      const noun=names[type as Fact]
      return {refuse:t(nothing+', because '+q(text(was))+' is not in the document.',nothing+', כי '+q(text(was))+' לא מופיע במסמך.')+(others.length?t(' It has '+(noun?(others.length>1?'these '+noun[1]:'this '+noun[0])+': ':'')+list(others.slice(0,6))+'. To correct one, write for example: '+example(text(now),others[0])+'.',
        ' '+(noun?(others.length>1?'אלה ה'+noun[3].replace(/^כתובות מייל$/u,'כתובות'):(/^(?:שעה|כתובת)/u.test(noun[2])?'זו ה':'זה ה')+noun[2])+' שבו: ':'כתוב בו: ')+list(others.slice(0,6))+'. כדי לתקן כתבו למשל: '+example(text(now),others[0])+'.'):'')}
    }
    chosen.push({was,now,places:same,others:[],dropped})
  }
  for(const item of chosen){
    // Monday, March 9: the two belong together.
    if(chosen.length>1){
      const together=item.places.filter(place=>chosen.every(other=>other===item||other.places.some(value=>value.part===place.part&&value.line===place.line)))
      if(together.length)item.places=together
      continue
    }
    // A plain number can mean a floor in one place, a price in the next and eggs in a third, and "the 1st" two dates.
    const loose=(item.was.type==='number'&&!item.was.unit||item.was.type==='date')&&new Set(item.places.map(place=>place.type+(place.type==='date'?'':(label(parts(doc)[place.part],place)??'')+(place.unit??'')))).size>1||
      item.was.type==='date'&&item.was.month===undefined&&new Set(item.places.map(place=>place.month)).size>1||new Set(item.places.map(place=>place.type==='time'?place.minutes:-1)).size>1
    if(wish.only&&!pick?.all){
      const chosen=item.places.filter(place=>wish.only!.some(one=>one.part===place.part&&one.start===place.start))
      item.others=item.places.filter(place=>!chosen.includes(place));item.places=chosen
      continue
    }
    if(item.places.length<2||wish.all||wish.command&&!loose||pick?.all||['phone','email','link'].includes(item.was.type))continue
    const words=said,every=item.places=[...item.places].sort((a,b)=>a.part-b.part||a.start-b.start)
    const score=(place:Found)=>{const line=topics(place.line);return words.filter(word=>shares([word],line)).length},best=Math.max(...every.map(score))
    let main=best?every.filter(place=>score(place)===best):[]
    if(pick)main=pick.at?every.filter((_,i)=>pick.at!.some(at=>(at<0?every.length+at:at)===i)):every.filter(place=>fold(place.line).includes(fold(pick.text??'\n')))
    // "Monday, March 9" is the day itself, "before Monday" refers to it.
    if(!main.length&&!pick&&item.was.type==='day'){
      const dated=every.filter(place=>all.some(value=>value.type==='date'&&value.part===place.part&&Math.min(Math.abs(value.start-place.end),Math.abs(place.start-value.end))<4))
      if(dated.length===1)main=dated
    }
    // Two places in one sentence are told apart by their value.
    const rows=every.slice(0,6).map(place=>q(shown(parts(doc)[place.part],place))),row=(place:To,i:number)=>rows.indexOf(rows[i])===rows.lastIndexOf(rows[i])?rows[i]:q(text(place))+': '+rows[i]
    if(!main.length)return {refuse:t(nothing+', because '+q(text(item.was))+' stands in '+every.length+' places:',nothing+', כי '+q(text(item.was))+' מופיע ב-'+every.length+' מקומות:')+bullets(every.slice(0,6).map(row))+
      t('Write '+(every.length>2?q('all of them'):q('both'))+', '+q('the first one')+' or '+q('the last one')+'.','כתבו '+(every.length>2?q('בכולם'):q('בשניהם'))+', '+q('הראשון')+' או '+q('האחרון')+'.')}
    item.places=main
    item.others=every.filter(place=>!main.includes(place))
  }
  // "I woke up at 14:30, not at 15:00" next to a party that starts at 15:00.
  const lead=fold(plain(wish.lead)),near=chosen.some(item=>item.places.some(place=>shares(said,topics(place.line)))),bareNumber=wish.pairs.every(pair=>pair.was.type==='number'&&!pair.was.unit&&!hour(pair.was)||pair.was.type==='number'&&!pair.was.unit&&chosen.some(item=>item.places.some(place=>place.type==='number')))
  const age=chosen.some(item=>item.places.some(place=>/\b(?:turn|turns|turning|turned|birthday|years? old|aged?)\b|חוגג|הולדת|(?<![א-ת])(?:בת|בן|בגיל|גיל)(?![א-ת])/iu.test(place.line)))
  const sure=wish.command||!!pick||near||sureLabel||['phone','email'].includes(wish.pairs[0].was.type)||(bareNumber&&!age?/^(?:(?:but|and|so|no|yes) )*(?:it|that|this|there)?(?:'s| is| are| was| were| should be| must be)?(?: (?:only|just|now))?$|^(?:זה|זו|זאת|יש|היה|היו|רק|יהיו|צריך להיות)*$/iu.test(lead):
    says(lead)||!topics(lead).length||plan.test(lead)||/^(?:it|this|that|there)(?!\p{L})|^(?:זה|זו|זאת)(?![א-ת])|^(?:i|we|he|she|they)(?:'m|'re|'s| am| are| is)(?!\p{L})|^(?:אני|אנחנו|הוא|היא) (?:בבית|פנויה?|פנויים|זמינה?|זמינים|חוזרת?|חוזרים|יכולה?|יכולים|יהיה|אהיה|נהיה|תהיה)(?![א-ת])/iu.test(lead)&&!elsewhere(lead,chosen.flatMap(item=>item.places)))
  if(!sure){
    const place=chosen[0].places[0],old=text({...place,unit:chosen[0].was.unit}),next=text({...place.to,text:writtenLike(place.to,place),unit:chosen[0].now.unit})
    return {refuse:t(nothing+', because I am not sure that '+q(old)+' in the document is meant. If it should say '+q(next)+', write: '+example(next,old)+'.',
      nothing+', כי לא בטוח שהכוונה ל'+q(old)+' שבמסמך. אם צריך להיות כתוב '+q(next)+', כתבו: '+example(next,old)+'.')}
  }
  // "Make it 15%" next to "Discount (10%): $170": the amounts would be wrong. The other wording calculates them.
  const share=chosen.find(item=>item.now.type==='percent'&&item.places.some(place=>discounted.test(place.line)&&valuesIn(place.line).some(value=>value.type==='money')))
  if(share)return {refuse:t(nothing+', because the amounts next to '+q(share.places[0].text)+' have to change as well. Write: '+q('Give them a '+share.now.text+' discount')+'.',nothing+', כי גם הסכומים שליד '+q(share.places[0].text)+' צריכים להשתנות. כתבו: '+q('תן להם '+share.now.text+' הנחה')+'.')}
  const edits:Edit[]=[],notes:string[]=[]
  let was='',now=''
  for(const item of chosen){
    for(const place of item.places){
      let form=writtenLike(place.to,place)
      const back=valuesIn(form)
      if(back.length!==1||!sameValue(place.to,back[0])&&place.to.type!=='time')form=place.to.text
      // "בשבת" becomes "ביום ראשון"
      if(place.text==='שבת'&&form!=='שבת'&&!/(?:יום|ימי) $/u.test(parts(doc)[place.part].slice(0,place.start))){
        if(/ה$/u.test(parts(doc)[place.part].slice(0,place.start)))return
        form='יום '+form
      }
      // "four years" for "36 months"
      const units=item.was.type==='number'&&item.was.unit&&item.now.unit&&fold(item.was.unit)!==fold(item.now.unit)&&!sameUnit(item.was.unit,item.now.unit),tail=units?parts(doc)[place.part].slice(place.end).match(/^\s+\p{L}+/u)?.[0]??'':''
      edits.push(article(parts(doc)[place.part],{part:place.part,start:place.start,end:place.end+tail.length,now:units?form+' '+item.now.unit:form}))
      was||=text({...place,unit:item.was.unit})
      now||=text({...place.to,text:form,unit:item.now.unit})
    }
    if(!item.others.length&&item.dropped?.length)item.others=item.dropped
    if(item.others.length)notes.push(item.others.length===1?t(q(shown(parts(doc)[item.others[0].part],item.others[0]))+' still says '+text(item.others[0])+'. Write '+q('there too')+' to change it as well.',
      'ב'+q(shown(parts(doc)[item.others[0].part],item.others[0]))+' עדיין כתוב '+text(item.others[0])+'. כדי לשנות גם אותו כתבו '+q('גם שם')+'.'):
      t(text(item.others[0])+' still stands in '+item.others.length+' other places. Write '+q('everywhere')+' to change them as well.',text(item.others[0])+' עדיין מופיע בעוד '+item.others.length+' מקומות. כדי לשנות גם אותם כתבו '+q('בכל מקום')+'.'))
  }
  // Only the person knows whether the weekday belongs to the new date.
  const changed=wish.pairs.length===1?chosen[0].places[0].type:undefined,partner=changed==='day'?'date':changed==='date'?'day':undefined
  const beside=partner&&all.find(value=>value.type===partner&&chosen[0].places.some(place=>value.part===place.part&&Math.min(Math.abs(value.start-place.end),Math.abs(place.start-value.end))<6))
  if(beside)notes.push(t('Please check the '+(partner==='day'?'weekday':'date')+' next to it ('+text(beside)+'), it is as before.','כדאי לבדוק את '+(partner==='day'?'היום':'התאריך')+' שלידו ('+text(beside)+'), הוא נשאר כמו שהיה.'))
  // "VAT 18%: $171"
  if(chosen[0].places[0].type==='percent'&&chosen[0].places.some(place=>valuesIn(place.line).some(value=>value.type==='money')))
    notes.push(t('The amounts are as before, so please check that they still add up.','הסכומים נשארו כמו שהיו, וכדאי לבדוק שהחישוב עדיין נכון.'))
  if(chosen[0].places[0].type==='money'&&all.some(value=>value.type==='money'&&!edits.some(edit=>edit.part===value.part&&edit.start<=value.start&&edit.end>=value.end)&&totals.test(value.line)))
    notes.push(t('I did not recalculate the total.','לא חישבתי מחדש את הסכום הכולל.'))
  else if(chosen[0].places[0].type==='money'&&totals.test(chosen[0].places[0].line)&&new Set(all.filter(value=>value.type==='money'&&!chosen[0].places.some(place=>place.part===value.part&&place.start===value.start)).map(value=>value.key)).size>1)
    notes.push(t('The other amounts are as before, so please check that they still add up.','שאר הסכומים נשארו כמו שהיו, וכדאי לבדוק שהחישוב עדיין נכון.'))
  else if(chosen[0].places[0].type==='money'&&all.some(value=>value.type==='money'&&owed.test(value.line)&&!edits.some(edit=>edit.part===value.part&&edit.start<=value.start&&edit.end>=value.end)))
    notes.push(t('The other amounts are as before, so please check that they still add up.','שאר הסכומים נשארו כמו שהיו, וכדאי לבדוק שהחישוב עדיין נכון.'))
  if(chosen.length>1){
    const after=changedDoc(doc,edits),first=moved(edits)[0],lines=new Set(edits.map(edit=>edit.part+':'+parts(doc)[edit.part].slice(0,edit.start).split('\n').length))
    return {edits,say:t('I changed ','שיניתי את ')+list(chosen.map(item=>{
      const place=item.places[0]
      return q(text(place))+t(' to ',' ל')+q(text({...place.to,text:edits.find(edit=>edit.part===place.part&&edit.end===place.end)?.now??place.to.text}))
    }))+(lines.size>1?t(' in '+lines.size+' places',' ב-'+lines.size+' מקומות'):'')+'.'+(lines.size>1?'':t(' It now says: '+q(shown(parts(after)[first.part],first))+'.',' עכשיו כתוב: '+q(shown(parts(after)[first.part],first))+'.').replace(/([.!?])([”"])\.$/u,'$1$2')),...(notes.length?{left:notes.join(' ')}:{})}
  }
  return done(say,was,now,edits,doc,notes.join(' '))
}
const totals=/(?<!\p{L})(?:sub)?total(?!\p{L})|(?<!\p{L})sum(?!\p{L})|סה["״]כ|סך הכל|סך הכול|(?:מחיר|סכום) כולל/iu
const owed=/(?<!\p{L})(?:are|is|be) (?:left|open)(?!\p{L})|(?<!\p{L})(?:remain(?:s|ing|der)?|balance|outstanding)(?!\p{L})|נשאר|נותר|יתרה/iu
const sameUnit=(a:string,b:string)=>stem(fold(a))===stem(fold(b))
/** 88213 and 88231, 4200 and 4300 */
const alike=(a:string,b:string)=>a!==b&&a.length>3&&a.length===b.length&&([...a].sort().join('')===[...b].sort().join('')||[...a].filter((digit,i)=>digit!==b[i]).length===1)

const matches=(doc:Doc,pattern:RegExp,flat:(text:string)=>string):Place[]=>parts(doc).flatMap((text,part)=>[...flat(text).matchAll(pattern)].map(m=>({part:part as 0|1,start:m.index,end:m.index+m[0].length,text:text.slice(m.index,m.index+m[0].length)})))
const addresses=(doc:Doc)=>matches(doc,addressPattern,fold)
const streets=(doc:Doc)=>matches(doc,streetPattern,text=>text.replace(/׳/gu,"'").replace(/״/gu,'"'))

// "[Your Phone Number]" waits for exactly this. The number of the landlord does not belong there.
const blanks:Partial<Record<Fact,RegExp>>={phone:/phone|mobile|cell|contact (?:number|info|details)|טלפון|נייד|פרטי (?:קשר|התקשרות)/iu,email:/e-?mail|contact (?:info|details)|דוא["״]ל|מייל/iu,address:/address|כתובת/iu,date:/\bdate\b|תאריך/iu}
const foreign=/recipient|landlord|client|customer|company|employer|manager|tenant|doctor|school|נמען|לקוח|בעל הדירה|חברה|מנהל|דייר/iu
/** "Name: ________", when the document has exactly one such line. */
function lineToFill(doc:Doc,fits:(label:string)=>boolean):(Place&{label?:string})[]{
  const found=[...doc.body.matchAll(/^([\s>*-]*([\p{L}][\p{L} '"״-]{1,30}?)\s*:\s*\**\s*)((?:\\?_){3,}|\.{4,}|…{2,})[ \t]*$/gmu)].filter(m=>fits(m[2]))
  return found.length===1?found.map(m=>({part:1 as const,start:m.index+m[1].length,end:m.index+m[1].length+m[3].length,text:m[3],label:m[2]+': '+m[3].replace(/\\/gu,'').slice(0,6)})):[]
}
const openPlaces=(doc:Doc,fits:(inside:string)=>boolean):(Place&{label?:string})[]=>parts(doc).flatMap((text,part)=>[...text.matchAll(/\\?\[([^\]\n\\]{2,60})\\?\](?!\()/gu)].filter(m=>fits(m[1])).map(m=>({part:part as 0|1,start:m.index,end:m.index+m[0].length,text:m[0]})))

/** Writes the value into the empty places of the document. */
function fill(open:(Place&{label?:string})[],now:string,doc:Doc,say:Say):Answer{
  const {t,q}=say,edits=open.map(place=>({...place,now})),after=changedDoc(doc,edits),first=moved(edits)[0],line=shown(parts(after)[first.part],first),blank=blankLabel(open[0])
  return {edits,say:t('I wrote '+q(now)+' in place of '+q(blank)+'.','כתבתי '+q(now)+' במקום '+q(blank)+'.')+(open.length>1||line===now?'':t(' It now says: '+q(line)+'.',' עכשיו כתוב: '+q(line)+'.').replace(/([.!?])([”"])\.$/u,'$1$2'))}
}
const blankLabel=(place:Place&{label?:string})=>place.label??place.text.replace(/\\/gu,'')

function fact(wish:Wish&{kind:'fact'},doc:Doc,say:Say,pick?:Pick):Answer|undefined{
  const {t,q,nothing,example,bullets}=say,noun=names[wish.what],blank=blanks[wish.what],open=blank?openPlaces(doc,inside=>blank.test(inside)&&!foreign.test(inside)).concat(lineToFill(doc,label=>blank.test(label)&&!foreign.test(label))):[]
  if(open.length)return fill(open,wish.now,doc,say)
  const all:Place[]=wish.what==='address'?wish.street?streets(doc):addresses(doc):allValues(doc).filter(value=>value.type===wish.what)
  const value=wish.what==='address'?undefined:valuesIn(wish.now)[0]??{type:wish.what as ValueType,start:0,end:wish.now.length,text:wish.now,key:wish.now.replace(/\D/gu,'')}
  const change=(places:Place[]):Answer=>{
    const edits:Edit[]=places.map(place=>({...place,now:value?writtenLike(value,place as unknown as Value):likeStreet(wish.now,place.text)})),text=(place:Place)=>place.text
    const answer=['day','date','money','number'].includes(wish.what)?values({kind:'values',pairs:[{was:places[0] as unknown as Value,now:value!}],lead:wish.topic,command:places.length===all.length,he:wish.he},doc,say):undefined
    if(wish.what==='address'){withFlat(edits,doc);withStreet(edits,doc)}
    return answer??done(say,wish.what==='address'?parts(doc)[edits[0].part].slice(edits[0].start,edits[0].end):text(places[0]),edits[0].now,edits,doc)
  }
  // "Change the street to Cedar" next to "Maple Street"
  const road=wish.street&&!hebrewText(wish.now)&&!new RegExp(' '+roads+'$','iu').test(wish.now)?all[0]?.text.match(/\s\S+$/u)?.[0]:undefined
  if(road)wish={...wish,now:wish.now+(wish.now===wish.now.toLowerCase()?road.toLowerCase():road)}
  const street=(text:string)=>fold(text).replace(/^(?:רחוב|רח')\s+/u,'')
  const key=(place:Place)=>wish.what==='phone'||wish.what==='email'?(place as Found).key:fold(place.text),different=[...new Map(all.map(place=>[key(place),place])).values()]
  if(wish.what==='phone'||wish.what==='email'||wish.what==='address'){
    if(value&&different.some(place=>key(place)===value.key)||!value&&different.some(place=>street(place.text)===street(wish.now)))return {refuse:t(nothing+'. The document already has '+q(wish.now)+'.',nothing+'. במסמך כבר כתוב '+q(wish.now)+'.')}
    if(!different.length&&wish.street)return
    if(!different.length)return {refuse:t(nothing+', because there is no '+noun[0]+' in the document. If it should be in there, write for example: '+q('Add my '+noun[0]+' '+wish.now+' at the end')+'.',
      nothing+', כי אין במסמך '+noun[2]+'. אם צריך להוסיף, כתבו למשל: '+q('תוסיף בסוף את '+(wish.what==='phone'?'הטלפון':wish.what==='email'?'המייל':'הכתובת')+' שלי '+wish.now)+'.')}
    const owner=(place:Place)=>ownerOf(parts(doc)[place.part],place)
    const chosen=pick?.at?single(different,pick):pick?.text?different.find(place=>key(place)===(valuesIn(pick.text!)[0]?.key??fold(pick.text!))):undefined
    const mine=different.filter(place=>owner(place)==='me')
    // "לזית" next to "רחוב הדקל" is probably הזית, and nobody can hear the difference.
    const named=(text:string)=>firstName(text)||familyName(text),old=street(different[0]?.text??'')
    if(wish.hidden&&different.length===1&&!pick&&/^ה[א-ת]{2}/u.test(old)&&!/^ה/u.test(wish.now)&&!named(old)&&!named(wish.now.split(' ')[0])){
      const kind=(parts(doc)[different[0].part].slice(0,different[0].start).match(/(?:רחוב|רח'|שדרות|שד'|סמטת)(?=\s+$)/u)?.[0]??'רחוב')+' ',whole=(name:string)=>example(kind+name,kind+different[0].text)
      return {refuse:nothing+', כי לא ברור לי איך כותבים את השם החדש, '+q('ה'+wish.now)+' או '+q(wish.now)+'. כתבו למשל: '+whole('ה'+wish.now)+' או '+whole(wish.now)+'.'}
    }
    // "Cedar Street" next to "7 Maple Street" leaves the number, so the answer asks.
    const numbered=!!wish.street&&different.length===1&&addresses(doc).some(place=>place.part===different[0].part&&place.start<different[0].end&&place.end>different[0].start)
    const unsure=different.length===1&&wish.mine&&owner(different[0])==='unsure'&&!pick?.yes&&!wish.street,vague=different.length===1&&(!!wish.unsure||numbered)&&!pick?.yes
    // "רחוב הנחל 7" and not only "הנחל 7"
    const whole=(place:Place)=>{const before=wish.what==='address'&&!/^(?:רחוב|רח')\s/u.test(place.text)?parts(doc)[place.part].slice(0,place.start).match(/(?:רחוב|רח')\s+$/u)?.[0]??'':'';return before+place.text}
    const one=chosen??(different.length===1&&!unsure&&!vague&&(owner(different[0])!=='other'||!wish.mine||pick?.yes)?different[0]:different.length>1&&wish.mine&&mine.length===1&&different.every(place=>owner(place))?mine[0]:undefined)
    if(pick?.all)return change(all)
    if(one)return change(all.filter(place=>key(place)===key(one)))
    if(unsure||vague)return {refuse:t(nothing+', because I am not sure '+(unsure?'that it is your '+noun[0]:'what is meant')+'. The document says '+q(shown(parts(doc)[different[0].part],different[0]))+'.',nothing+', כי לא ברור לי '+(unsure?'שזה שלך':'מה הכוונה')+'. במסמך כתוב '+q(shown(parts(doc)[different[0].part],different[0]))+'.').replace(/([.!?])([”"])\.$/u,'$1$2')+
      t(' If '+q(whole(different[0]))+' should become '+q(whole({...different[0],text:wish.what==='address'?likeStreet(wish.now,different[0].text):wish.now}))+', write '+q('yes')+'.',' אם צריך לשנות את '+q(whole(different[0]))+' ל'+q(whole({...different[0],text:wish.now}))+', כתבו '+q('כן')+'.')}
    if(different.length===1)return {refuse:t(nothing+', because the only '+noun[0]+' in the document seems to be of somebody else: '+q(shown(parts(doc)[different[0].part],different[0]))+'. If it is yours, write: '+example(wish.now,different[0].text)+'.',
      nothing+', כי נראה ש'+noun[2]+' היחיד במסמך שייך למישהו אחר: '+q(shown(parts(doc)[different[0].part],different[0]))+'. אם הוא שלך, כתבו: '+example(wish.now,different[0].text)+'.')}
    return {refuse:t(nothing+', because the document has '+different.length+' '+noun[1]+' and I cannot tell which one you mean:',nothing+', כי יש במסמך '+different.length+' '+noun[3]+' ולא ברור לאיזה מהם הכוונה:')+bullets(different.slice(0,6).map(place=>place.text+': '+q(shown(parts(doc)[place.part],place))))+
      t('Write for example: '+example(wish.now,different[0].text)+'.','כתבו למשל: '+example(wish.now,different[0].text)+'.')}
  }
  // "Change the rent to $1,250": the amount in the sentence about the rent, or the only one.
  const counted=wish.what==='number'?allValues(doc).filter(item=>item.type==='money'||item.type==='number'):all
  const words=topics(wish.topic),score=(place:Place)=>{const line=topics((place as Found).line);return words.filter(word=>shares([word],line)).length}
  const best=Math.max(0,...counted.map(score)),near=best?counted.filter(place=>score(place)===best):[],general=/^(?:(?:the|total) )?(?:date|day|time|price|amount|total|month|percentage|ה?תאריך|ה?יום|ה?שעה|ה?מחיר|ה?סכום|ה?חודש)$/iu.test(wish.topic)
  const picked=pick?.at?single(different,pick):pick?.text?different.find(item=>fold(item.text).includes(fold(pick.text!))):undefined
  const place=picked?all.filter(item=>key(item)===key(picked)):near.length===1?near:different.length===1&&general?all:[]
  if(!place.length&&general&&different.length>1)return {refuse:t(nothing+', because the document has '+different.length+' '+noun[1]+' and I cannot tell which one you mean:',nothing+', כי יש במסמך '+different.length+' '+noun[3]+' ולא ברור לאיזה מהם הכוונה:')+bullets(different.slice(0,6).map(item=>item.text+': '+q(shown(parts(doc)[item.part],item))))+
    t('Write for example: '+example(wish.now,different[0].text)+'.','כתבו למשל: '+example(wish.now,different[0].text)+'.')}
  return place.length?change(place):undefined
}
// "Questions? Please call …" can only be about the person who writes. "The office answers at …" can be about somebody else.
const contacts=new Set(('question questions call phone telephone tel mobile cell number numbers no nr whatsapp email e mail e-mail address contact contacts details detail reach text write send message messages please if you have any for more information info help further is are at on under to or by can could may reply answer answers let know just simply a an the this via through and want like would need feel free do not hesitate with in case of doubt get touch up register registration sign rsvp respond confirm book order come join who anyone everyone '+
  'שאלה שאלות לשאלות בשאלות נוספות נוסף טלפון הטלפון בטלפון לטלפון טל נייד בנייד מספר במספר למספר מייל המייל במייל למייל אימייל האימייל באימייל דוא"ל בדוא"ל כתובת בכתובת לכתובת אפשר ניתן להתקשר התקשרו תתקשרו להשיג לפנות פנו כתבו לכתוב לשלוח שלחו הודעה הודעות נשמח אנא נא בבקשה אם יש לכם לך מישהו ליצירת יצירת קשר לפרטים פרטים מידע לבירורים לבירור להרשמה הרשמה לאישור הגעה או גם עוד עם את אל ב ל של מי שרוצה לבוא מוזמן מוזמנת מוזמנים ווטסאפ וואטסאפ בווטסאפ בוואטסאפ').split(' '))
/** Whose number is it? "Call me at …" is mine, "I will call you at …" is not. */
function ownerOf(text:string,at:Range):'me'|'other'|'unsure'|undefined{
  const line=around(text,at),from=line.indexOf(text.slice(at.start,at.end)),before=fold(line.slice(0,from)),near=before.slice(-60)
  if(/\b(?:your|you at|you on|you under|his|her|their)\b[^,;]*$|(?:שלך|שלכם|אליך|אלייך|אליכם|אותך|אתכם|שלו|שלה|שלהם)(?![א-ת])[^,;]*$/iu.test(near))return 'other'
  if(/\b(?:me|my|us|our|i)\b|(?:שלי|שלנו|אליי|אלי|אלינו|אותי|אותנו|לי|לנו)(?![א-ת])/iu.test(near))return 'me'
  // "Contact Tom Levi at …"
  if(/\b(?:contact|call|reach|ask|with|to|for)\b/iu.test(near)&&/(?<!^)\p{Lu}\p{L}+/u.test(line.slice(Math.max(0,from-60),from).replace(/^\P{L}*\p{L}+/u,''))||peopleIn([line.slice(0,from)]).length)return 'other'
  const rest=text.slice(at.end).split('\n').filter(item=>item.trim())
  if(rest.length<4&&closingAt(text)!==undefined&&at.start>closingAt(text)!.start)return 'me'
  return (before.match(/\p{L}+(?:["'-]\p{L}+)*/gu)??[]).some(word=>!contacts.has(word))?'unsure':undefined
}

const farewell=new RegExp('^(?:(?:very |most )?(?:sincerely|respectfully|cordially|faithfully|truly)(?: yours)?|yours(?: (?:very |most )?(?:sincerely|truly|faithfully|respectfully))?|(?:with |my |our )?(?:(?:best|kind|kindest|warm|warmest|many|friendly|good|sincere|heartfelt|deepest) (?:and (?:best|kind|warm) )?)*(?:regards|wishes|thanks|greetings|gratitude|appreciation)|'+
  '(?:with |lots of |much |all my )?(?:love|gratitude|appreciation|thanks|hugs|respect)|all the best|best|cheers|take care|see you(?: \\p{L}+){0,2}|thank you(?: [^.!?\\n]{2,60})?|thanks(?: [^.!?\\n]{2,60})?|with [^.!?\\n]{3,50}|'+
  'ב(?:ברכה|ברכת|תודה|כבוד|אהבה|ידידות|הערכה|הוקרה|חיבה|איחולי|ציפייה|תקווה|כבוד רב)(?: [^.!?\\n]{2,50})?|(?:המון |רוב |הרבה )?תוד(?:ה|ות)(?: [^.!?\\n]{2,50})?|שלכם?|שלך|אוהבים|אוהבת|אוהב|נשיקות|להתראות|נתראה|כל טוב)(?<mark>[,!.]?)$','iu')
/** The line "Sincerely," near the end, with the short lines below it. */
function closingAt(body:string){
  const lines:{start:number,text:string}[]=[]
  let start=0
  for(const text of body.split('\n')){lines.push({start,text});start+=text.length+1}
  for(let i=lines.length-1;i>=0&&i>lines.length-12;i--){
    const text=visible(lines[i].text.replace(/\\$/u,'')),mark=text.match(farewell),below=lines.slice(i+1).filter(line=>line.text.trim())
    if(!mark||/^\s*(?:#|[-*+] |\d+\.|\|)/u.test(lines[i].text))continue
    // "Thank you for your request." in the text is a sentence, "Thank you," at the end is a farewell.
    if(mark.groups!.mark==='.'||below.length>5||/^(?:thank|with |תודה )/iu.test(text)&&mark.groups!.mark!==','&&below.length>4)continue
    if(below.some(line=>/^\s*(?:#|[-*+] |\d+\.\s|\|)/u.test(line.text)||/[.!?:]$/u.test(visible(line.text))&&!/_{3}|\.{4}|…{2}/u.test(line.text)&&!/(?:Inc|Ltd|Co|Jr|Sr|בע"מ)\.?$/u.test(visible(line.text))||visible(line.text).length>90))return
    return {start:lines[i].start,end:lines[i].start+lines[i].text.length,text,below}
  }
}

const ownBlank=/^(?:(?:please )?(?:insert |add )?(?:your|my|sender(?:'s|’s)?|author(?:'s|’s)?|signatory(?:'s|’s)?)(?: (?:own|full|first|last|printed|legal))* name(?: here| and [\p{L} ]+)?|(?:your )?signature|name of (?:the )?(?:sender|author|signatory)|(?:ה)?שמ(?:ך|כם|י)(?: המלא)?(?: ו[א-ת ]+)?|(?:ה)?שם (?:שלך|שלכם|שלי|השולחת?|החותמת?|הכותבת?)(?: המלא)?|(?:ה)?שם (?:מלא|המלא) (?:שלך|שלכם)|חתימ(?:ה|תך|תכם))$/iu
const anyBlank=/^(?:(?:full |first |printed )?name|(?:ה)?שם(?: (?:ה)?מלא| פרטי(?: ושם משפחה| ומשפחה)?)?)$/iu
const relativeWord=/^(?:grandma|grandpa|grandmother|grandfather|granny|nana|mom|mum|mommy|mummy|dad|daddy|mother|father|aunt|auntie|uncle|cousin|teacher|coach|(?:ה)?(?:סבתא|סבא|אמא|אימא|אבא|דודה?|גננת|מורה|מדריכה?|מאמנת?|שכנה?|חברה?))$/iu
const letterWord=/(?<!\p{L})(?:letter|note|message|e-?mail|recommendation|reference|application|complaint|apology|resignation)(?!\p{L})|(?<![א-ת])ה?(?:מכתב|הודעה|הודעת|פתק|מייל|המלצה|המלצת|מומלץ|מומלצת|תלונה|תלונת|בקשה|בקשת|התנצלות|התפטרות|פנייה|פניית|ברכה|ברכת)(?![א-ת])/iu
const guide=/(?<!\p{L})(?:how to|tips|guide|template|samples?|examples?|lists?|plan|table|rules|checklist|story|poem)(?!\p{L})|(?<![א-ת])(?:איך|טיפים|מדריך|דוגמאות|דוגמה|תבנית|רשימה|רשימת|תוכנית|טבלה|טבלת|כללים|כללי|סיפור|שיר)(?![א-ת])/iu
const writer=/(?<!\p{L})(?:i|i['’](?:m|ve|d|ll)|we|we['’](?:re|ve|d|ll)|my|our|me|us)(?!\p{L})|(?<![א-ת])(?:אני|אנחנו|אנו|שלי|שלנו|לי|לנו|אותי|אותנו|אצלי|אצלנו|איתי|איתנו|אליי|אלינו|ממני)(?![א-ת])/iu
/** "I am writing to recommend Dana Levi …" without "Dear …" is a letter when its title or the request for it says so. */
const ofLetter=(doc:Doc,said:string[])=>!guide.test(doc.title)&&writer.test(doc.body)&&(letterWord.test(doc.title)||said.some(text=>letterWord.test(text)&&!guide.test(text)&&shares(topics(text),topics(doc.title+' '+doc.body))))
function sign(wish:Wish&{kind:'sign'},doc:Doc,say:Say):Answer|undefined{
  const {t,q,nothing,exact}=say,body=doc.body,close=closingAt(body)
  let name=wish.name
  const below=close?.below[0],written=below&&visible(below.text)
  // "שם המשפחה שלי הוא ארוך" says something about the name.
  if(wish.unsure&&wish.part&&!written)return {refuse:t(nothing+', because I am not sure that '+q(name)+' is a family name. If it is, write: '+q('My name is '+name)+'.',nothing+', כי לא בטוח ש'+q(name)+' הוא שם משפחה. אם כן, כתבו: '+q('שמי '+name)+'.')}
  const open=openPlaces(doc,inside=>ownBlank.test(inside.trim())).concat(close?openPlaces(doc,inside=>anyBlank.test(inside.trim())).filter(place=>place.part===1&&place.start>close.start):[]).concat(lineToFill(doc,label=>anyBlank.test(label.trim())||ownBlank.test(label.trim())&&!/signature|חתימ/iu.test(label)))
  if(open.length){
    const label=open[0].label??open[0].text.replace(/\\/gu,'')
    return {edits:open.map(place=>({...place,now:name})),say:t('I wrote '+q(name)+' in place of '+q(label)+'.','כתבתי '+q(name)+' במקום '+q(label)+'.')}
  }
  // Nobody knows which of two people writes, or whether a name that no list has should stay.
  // With the same words in the greeting, the exact command would change both.
  const taken=(old:string):Answer=>({refuse:t(nothing+', because '+q(old)+' stands at the end. If it should say '+q(name)+', write: ',nothing+', כי בסוף כתוב '+q(old)+'. אם צריך להיות כתוב '+q(name)+', כתבו: ')+(find(old,doc).length>1?t(q('The letter is from '+name+', not '+old)+'.',q('המכתב מ'+name+', לא מ'+old)+'.'):exact(name,old))})
  const both=(old:string)=>/(?:\s(?:and|&|\+)\s|,\s*\p{L}|\sו(?=[א-ת]{2}))/iu.test(old)&&old.split(/\s+(?:and|&|\+)\s+|,\s*|\s+ו(?=[א-ת]{2})/iu).filter(item=>firstName(item.trim().split(/\s+/u)[0])).length>1
  // "Zuzka" and "סבתא שושנה" are somebody no list knows, "Bright Heating" can be a company.
  const stranger=(old:string)=>{
    const own=unknownSigner(old,[])?.split(/\s+/u)
    // "לוי גינון" is a firm, "Rose Hill" a person or a place.
    if(own&&own.length>1&&hebrewText(own[0])&&familyName(own[0])&&!firstName(own[0])&&!familyName(own[1]))return false
    if(own?.length===2&&!!firstName(own[0]))return true
    return !!own&&!placeWord.test(own.at(-1)!)&&(own.length===1||!!wish.part||relativeWord.test(own[0])||name.split(' ').some(word=>own.some(item=>resembles(word,item))))
  }
  // "My name is Dana Levi and I live in flat 3" above the signature "Dana"
  const above=(old:string,from:number)=>{
    const word=personOf(old)?.given[0]??old,place=find(word,doc).find(place=>place.part===1&&place.start<from&&sideAt(doc,from,{...place,now:''})==='signer')
    return place?t('This still says '+word+': '+q(shown(body,place))+'.','כאן עדיין כתוב '+word+': '+q(shown(body,place))+'.').replace(/([.!?])([”"])\.$/u,'$1$2'):''
  }
  // "My last name is Klein" keeps the first name.
  const half=(who:Person|undefined)=>wish.part==='last'&&who&&(who.given.length||who.title)?[who.title&&!who.given.length?who.title:'',...who.given,name].filter(Boolean).join(' '):wish.part==='first'&&who?.family.length&&who.given.length?[name,...who.family].join(' '):name
  if(close&&written){
    if(both(written))return taken(written)
    const at=below.start+below.text.indexOf(below.text.trim()),own=written.replace(/[,.]$/u,'').split(/\s+/u),old=isPerson(own)||own.length===1&&firstName(own[0])?personOf(written):undefined,known=old&&(firstName(old.given[0]??'')||old.title)
    if(known)name=half(old)
    if(wish.unsure&&fold(written)!==fold(name))return taken(written)
    if(fold(written)===fold(name))return {refuse:t(nothing+', because '+q(name)+' is already under '+q(close.text)+'.',nothing+', כי '+q(name)+' כבר כתוב מתחת ל'+q(close.text)+'.')}
    if(old&&known){
      const next=personOf(name)
      if(old.family.length&&next?.family.length)return person({kind:'person',was:old,now:next,old:written,sure:true,side:'signer',he:wish.he},doc,say)
      const from=below.text.indexOf(written)
      if(from>=0)return done(say,written,name,[{part:1,start:below.start+from,end:below.start+from+written.length,now:name}],doc,above(written,below.start+from))
    }
    if(stranger(written))return taken(written)
    // "Levi Garden Care" stays under the name.
    return {edits:[{part:1,start:at,end:at,now:name+'  \n'}],say:t('I wrote '+q(name)+' under '+q(close.text)+'.','כתבתי '+q(name)+' מתחת ל'+q(close.text)+'.'),left:t(q(written)+' still stands below it.',q(written)+' עדיין כתוב מתחת.')}
  }
  if(close){
    const end=close.start+body.slice(close.start,close.end).replace(/(?:\s|\\)+$/u,'').length
    return {edits:[{part:1,start:end,end:body.length,now:'  \n'+name}],say:t('I wrote '+q(name)+' under '+q(close.text)+'.','כתבתי '+q(name)+' מתחת ל'+q(close.text)+'.')}
  }
  // A letter without a farewell gets the name at its end. A small model leaves out "Dear …" as well.
  const greeting=visible(body.split('\n').find(line=>line.trim())??'')
  if((ofLetter(doc,say.said)||/^(?:dear|hi|hello|hey|to whom)\b|^(?:שלום|היי|הי|לכבוד|לכל)(?![א-ת])|(?:היקר|היקרה|היקרים|היקרות|יקרים|יקרה|יקר),?$/iu.test(greeting))&&!/[|]\s*$/u.test(body.trim())){
    const end=body.trimEnd().length,from=body.lastIndexOf('\n',end-1)+1,written=visible(body.slice(from,end)),next=personOf(name)
    // "Dana" alone in the last paragraph is the name of somebody who signed before. The last guest of a list is not.
    // So is "Pat" in the line below "See you at 5."
    const alone=/(?<![:：]\s*)\n[^\S\n]*\n$|(?:\p{L},|[.!?])[^\S\n]*\\?\n$/u.test(body.slice(0,from))&&!valuesIn(written).length&&!/^\s*(?:#|[-*+] |\d+\.|\|)/u.test(body.slice(from)),own=written.split(/\s+/u),old=alone&&(isPerson(own)||own.length===1&&firstName(own[0]))?personOf(written):undefined
    // "Bring Alex. Pat"
    const tail=alone?undefined:body.slice(0,end).match(/[.!?]\s+(\p{L}[\p{L}'’-]+(?: \p{L}[\p{L}'’-]+)?)$/u)?.[1]
    if(tail&&(firstName(tail.split(' ')[0])||familyName(tail))&&!farewell.test(tail)&&fold(tail)!==fold(name))return taken(tail)
    if(alone&&(both(written)||wish.unsure&&!!old||!old&&!/[.!?:]$/u.test(written)&&stranger(written)))return taken(written)
    if(old)name=half(old)
    if(old&&(firstName(old.given[0]??'')||old.title)){
      if(fold(written)===fold(name))return {refuse:t(nothing+', because '+q(name)+' is already at the end.',nothing+', כי '+q(name)+' כבר כתוב בסוף.')}
      if(old.family.length&&next?.family.length)return person({kind:'person',was:old,now:next,old:written,sure:true,side:'signer',he:wish.he},doc,say)
      const at=body.indexOf(written,from)
      if(at>=0)return done(say,written,name,[{part:1,start:at,end:at+written.length,now:name}],doc,above(written,at))
    }
    return {edits:[{part:1,start:end,end:body.length,now:'\n\n'+name}],say:t('I wrote '+q(name)+' at the end.','כתבתי '+q(name)+' בסוף.')}
  }
  return {refuse:t(nothing+', because the document has no place for a signature. If your name should be in there, tell me where.',nothing+', כי אין במסמך מקום לחתימה. אם השם צריך להופיע בו, כתבו לי איפה.')}
}

/** One place that a new value can mean. `row` is its line in the list, and `name` what stands there now. */
type Option={row:string,name:string,line:string,
  /** The new value in the form of the document: "August 15" for "august 15" */
  now?:string,open?:boolean,doubt?:boolean,guess?:boolean,answer:(all:boolean,pick?:Pick)=>Answer|undefined}
const nameBlank=/(?<!\p{L})names?(?!\p{L})|(?<!\p{L})[הל]?שם(?!\p{L})|(?<!\p{L})שמ(?:ך|כם|ו|ה)(?!\p{L})/iu,noPerson=/company|business|firm|street|school|organi[sz]ation|file|project|product|event|city|bank|חברה|עסק|רחוב|בית ה?ספר|ארגון|קובץ|פרויקט|מוצר|אירוע|עיר|עמותה|בנק/iu
const resembles=(a:string,b:string)=>fold(a)===fold(b)||distance(fold(a),fold(b))<=(Math.min(a.length,b.length)>5?2:1)
/** The name under "Kind regards," when no list knows it. "The Management" and "Levi Garden Care" are nobody. */
function unknownSigner(line:string|undefined,known:string[]){
  const name=visible(line??'').replace(/[\s,.\\]+$/u,''),words=name.split(/\s+/u)
  return name&&words.length<3&&personOf(name)&&!words.some(word=>light.has(fold(word))||nobody.test(word)||/\d/u.test(word))&&(hebrewText(name)?!words.some(word=>/^ה/u.test(word)):capitals(words))&&!known.some(item=>fold(name).includes(fold(item))||fold(item).includes(fold(name)))?name:undefined
}
/** Streets with this name have the article: "רחוב הזית". */
const streetNouns=new Set('זית אלון דקל תמר גפן רימון תאנה שקד אורן ברוש ערבה שיטה ארז נחל גן שדה ים אגם הר עמק מעיין מעין באר גשר תחנה נביאים מלכים עצמאות תקווה מייסדים חלוצים נשיא פרחים ורדים שושנים רקפות כלניות נרקיסים אלונים זיתים דקלים תמרים ארזים אירוס חרצית יסמין סחלב סביון לילך חצב נורית הגנה פלמ"ח לח"י אצ"ל מכבים חשמונאים שופטים כהנים לויים מגינים ניצחון שלום אחווה רעות חרות חירות צנחנים טייסים רב אמנים סופרים משוררים מלאכה תעשייה יצירה צבר דוכיפת סנונית נשר עגור ירדן גולן גליל נגב כרמל גלבוע תבור חרמון ארבל'.split(' '))
const streetPeople=new Set("הרצל ויצמן וייצמן רוטשילד ז'בוטינסקי זבוטינסקי סוקולוב ביאליק אחד דיזנגוף אלנבי בגין רבין בלפור ארלוזורוב נורדאו בוגרשוב בורוכוב אבן שאול דוד שלמה טרומפלדור פינסקר אוסישקין גורדון כצנלסון טשרניחובסקי שלונסקי אלתרמן עגנון ברנר סמילנסקי שינקין רמב\"ם רש\"י הרמב\"ם יהודה בן בר בת רבי רבנו קרן יד מונטיפיורי שפירא ברודצקי איינשטיין לילינבלום מאפו פרישמן שרת אשכול מאיר גולדה".split(' '))
const nobody=/^(?:the|your|our|my|all|everyone|team|staff|management|committee|board|office|family|parents?|neighbou?rs?|tenants?|friends?|customer|service|services|care|company|inc|ltd|signature|date|phone|email|name|צוות|ועד|משפחת|הנהלת|חברת|עמותת|שכנה?|שכנים|שכניכם|שלכם|שלך|חתימה|תאריך|שם|טלפון|דיירים?|דיירי|לקוחה?|מנהלת?|בית)$/iu
/** The names that stand directly at this word: "our cat Milo", "Milo, our cat", "החתולה שלנו פיצי", "לחתן קוראים רמי". */
function beside(role:string,doc:Doc,people:string[]){
  const he=hebrewText(role),noun=escape(fold(role)),found:string[]=[],text=parts(doc).join('\n\n'),flat=fold(text),name=he?"([א-ת][א-ת'\"-]+(?: [א-ת][א-ת'\"-]+)?)":"([\\p{L}][\\p{L}'-]+(?: [\\p{L}][\\p{L}'-]+)?)"
  // "the teacher, Mrs. Levi, …" and "Mr. Haddad, our neighbour": the whole name with its title, and never the title alone.
  const around=(at:number)=>[...people].sort((a,b)=>b.length-a.length).find(item=>{for(let i=flat.indexOf(fold(item));i>=0;i=flat.indexOf(fold(item),i+1))if(i<=at&&at<i+item.length)return true;return false})
  const add=(start:number,length:number,marked:boolean)=>{
    const own=text.slice(start,start+length),words=own.split(' ')
    const person=around(start)??people.find(item=>fold(own).startsWith(fold(item))||fold(item).split(' ')[0]===fold(words[0]))
    if(person){found.push(person);return}
    if(isTitle(words[0]))return
    if(!he){
      const upper=words.findIndex(word=>!/^\p{Lu}/u.test(word)||light.has(fold(word))),only=upper<0?words:words.slice(0,upper)
      if(only.length)found.push(only.join(' '))
      return
    }
    // Every Hebrew word looks like a name. It has to be called one, or stand in the text again.
    const [word]=words,again=flat.match(new RegExp('(?<![א-ת])[ולבמכש]{0,2}'+escape(fold(word))+'(?![א-ת])','gu'))?.length??0
    if((marked||again>1)&&!light.has(fold(word))&&!ordinaryWord(word)&&!/^ה/u.test(word))found.push(word)
  }
  const after=he?new RegExp('(?<![א-ת])[ולבמכשה]{0,3}'+noun+'(?: של(?:י|נו|ה|ו|כם|הם))?,? \\(?((?:(?:בשם|ששמ[הו]|שמ[הו]|קוראים (?:לה|לו)|קוראים|נקרא|נקראת|היא|הוא) )?)'+name,'gu'):
    new RegExp('(?<!\\p{L})'+noun+"(?:'s name)?,? \\(?((?:(?:is |was )?(?:called |named )?)?)"+name,'giu')
  for(const match of flat.matchAll(after))add(match.index+match[0].length-match[2].length,match[2].length,/\S/u.test(match[1]))
  const front=he?new RegExp('(?<![א-ת])'+name.replace('(?: ','(?: (?!של)')+',? ה'+noun+'(?![א-ת])','gu'):new RegExp('(?<!\\p{L})'+name+',? (?:(?:is|was) )?(?:our|my|the|a|your|his|her) (?:\\p{Ll}+ )?'+noun+'(?!\\p{L})','giu')
  for(const match of flat.matchAll(front)){
    // "Our cat Milo" was found above. "This is Milo, our cat" needs the last words before the comma.
    const words=match[1].split(' '),last=words.length>1&&!/^\p{Lu}/u.test(text.slice(match.index))?words[1]:match[1],at=match.index+match[1].length-last.length
    // "Letter to the Teacher" and "Tom asked the teacher": another word stands between.
    if(!he&&words.length>1&&/^\p{Lu}/u.test(text.slice(match.index))&&/^\p{Ll}/u.test(text.slice(match.index+words[0].length+1))&&!/^(?:is|was)$/u.test(words[1]))continue
    if(around(at)||(he?!!knownFirst(last.split(' ')[0]):/^\p{Lu}/u.test(text.slice(at))&&!light.has(fold(last.split(' ')[0]))))add(at,last.length,false)
  }
  return [...new Map(found.map(item=>[fold(item),item])).values()]
}
const honours=(title:string)=>/^(?:mrs|ms|miss|גב'|ה?גברת)\.?$/u.test(fold(title))?'she':/^(?:mr|sir|מר|ה?אדון)\.?$/u.test(fold(title))?'he':'other'
/** Who or which empty place "the name" can be. */
function namePlaces(wish:Wish&{kind:'new'},doc:Doc,say:Say):{options:Option[],known:boolean}{
  const {t,q}=say,now=personOf(wish.now)
  if(!now)return {options:[],known:false}
  const text=wish.title?[doc.title]:parts(doc),close=closingAt(doc.body),signer=wish.title?undefined:unknownSigner(close?.below[0]?.text,peopleIn(text)),guessed=[...new Set([...maybePeople(text),...(signer?[signer]:[])])]
  const seen=text.join('\n\n'),everyone=[...peopleIn(text).filter(name=>!guessed.some(whole=>fold(whole).endsWith(' '+fold(name)))),...guessed].sort((a,b)=>seen.indexOf(a)-seen.indexOf(b)).flatMap(name=>{const who=personOf(name);return who?[{name,who}]:[]}),people=everyone.filter(item=>fold(item.name)!==fold(wish.now)),known=people.length<everyone.length
  // "Maia" is a better spelling of "Maya", also when others are named.
  const near=people.filter(({who})=>{
    const next=[...now.given,...now.family],old=now.family.length||!who.family.length||!who.given.length?[...who.given,...who.family]:who.given
    return next.length===old.length&&next.every((word,i)=>resembles(word,old[i]))
  })
  // "My daughter's name is Noa Levi" next to a letter to the landlord
  if(wish.kin&&!near.length&&!ofChild(doc.title+'\n'+doc.body))return {options:[],known:false}
  const option=({name,who}:typeof everyone[number]):Option=>{
    const own=[...now.given,...now.family]
    // "The teacher's name is Cohen" next to "Mrs. Levi": the title stays.
    const surname=!!wish.role&&!!who.title&&!who.given.length&&!now.title&&own.length===1&&(wish.part?wish.part==='last':!!familyName(own[0])||!firstName(own[0]))
    const next=surname?{title:who.title,given:[],family:own}:wish.part==='first'&&who.family.length?{title:'',given:own,family:who.family}:wish.part==='last'&&who.given.length?{title:'',given:who.given,family:own}:!now.family.length&&!now.title&&who.given.length&&who.family.length&&near.some(item=>item.who===who)?{...now,family:who.family}:now,first=find(name,doc)[0]
    const line=first?shown(parts(doc)[first.part],first):name
    // "Mr. Novak" gets a letter from Noa Levi, he is not called so.
    return {row:q(name)+(line===name?'':': '+q(line)),name,line,doubt:!who.given.length&&!now.title&&!surname,...(guessed.includes(name)?{guess:true}:{}),answer:(_,pick)=>person({kind:'person',was:who,now:next,old:name,sure:true,he:wish.he},doc,say,pick)}
  }
  const addressed=(name:string)=>find(name,doc).some(place=>/(?:^|\n)\s*(?:dear|hi|hello|hey|to:?|לכבוד|שלום|היי|אל:?|ל)\s*$/iu.test(parts(doc)[place.part].slice(0,place.start)))
  // "The cat's name is Simba" next to "our cat Milo"
  if(wish.role){
    const greeted=/^(?:recipient|addressee|reader|נמענת?|מקבלת?)$/u.test(wish.role)?people.filter(({name})=>addressed(name)):[]
    const called=greeted.length?greeted.map(item=>item.name):beside(wish.role,doc,peopleIn(text)),[name]=called
    const first=personOf(name??'')
    if(called.length===1&&(fold(name)===fold(wish.now)||!now.family.length&&!!first?.given.length&&fold(first.given.join(' '))===fold(now.given.join(' '))))return {options:[],known:true}
    if(called.length===1){
      const who=people.find(item=>fold(item.name)===fold(name)),first=find(name,doc)[0],line=first?shown(parts(doc)[first.part],first):name
      return {options:[who?option(who):{row:q(name)+(line===name?'':': '+q(line)),name,line,answer:()=>phrase({kind:'phrase',was:name,now:wish.now,sure:true,lead:'',quoted:true,he:wish.he},doc,say)}],known:false}
    }
  }
  // The text does not speak about a cat at all. "The groom's name is Samuel Ortega" next to Samuel Ortiz is clear.
  const spoken=!!wish.role&&new RegExp('(?<!\\p{L})'+(hebrewText(wish.role)?'[ולבמכשה]{0,3}':'')+escape(fold(wish.role)),'u').test(fold(seen))
  // "The doctor's name is Dan Cohen" in a letter to Rose that says "the doctor will call you": Rose is not the doctor. "Letter to the Doctor" and "you are the best doctor" say that she is.
  const role=escape(fold(wish.role??'')),reader=!!wish.role&&people.some(({name})=>addressed(name))&&(new RegExp(hebrewText(role)?'(?<![א-ת])ל'+role+'(?![א-ת])':"(?<!\\p{L})(?:to|dear) (?:[\\p{L}'-]+ ){0,3}"+role,'u').test(fold(doc.title))||
    new RegExp("(?<!\\p{L})(?:you(?:'re| are| were)|as|being|אתה|אתם|אתן|היית|הייתם|בתור)(?: [\\p{L}'-]+){0,4} [ולבמכשה]{0,3}"+role,'u').test(fold(seen))),apart=!!wish.role&&spoken&&!reader
  // "The student is called Leo Carter" next to Liam Carter: the family name says that he is meant.
  const related=!!wish.role&&!wish.change&&!spoken&&!wish.ours&&!!now.family.length&&people.some(({who})=>fold(who.family.join(' '))===fold(now.family.join(' '))),foreign=!!wish.role&&!wish.change&&!spoken&&!related
  if(near.length===1&&!guessed.includes(near[0].name)&&(wish.sure||people.length===1)&&wish.place!=='blank')return {options:[option(near[0])],known}
  if(!near.length&&wish.place!=='blank'){
    // "Ms. Dunn" next to Ms. Donovan and Liam Carter: a title stands for the one who has a title.
    if(now.title&&!now.given.length){
      const honoured=people.filter(({who})=>who.title),[one]=honoured
      // "The doctor is called Dr. Stern" next to "The doctor says …" is news and no other name for Ms. Donovan.
      if(spoken&&!wish.change&&!honoured.some(({who})=>honours(who.title)===honours(now.title)))return {options:[],known:false}
      if(honoured.length)return {options:honoured.map(item=>({...option(item),...(apart||!wish.sure||honoured.length>1||honours(one.who.title)!==honours(now.title)?{guess:true}:{})})),known}
      if(people.length)return {options:people.map(item=>({...option(item),guess:true})),known}
    }
    // "The teacher's surname is Dunn" next to Ms. Donovan
    if(wish.role&&!now.family.length&&!firstName(now.given[0]??'')&&(wish.part==='last'||familyName(now.given[0]??''))){
      const honoured=people.filter(({who})=>who.title)
      if(honoured.length===1)return {options:[{...option(honoured[0]),now:honoured[0].who.title+' '+wish.now,...(apart||wish.part==='last'&&foreign?{guess:true}:{})}],known}
    }
    // "Ellen Carter" next to Helen Carter and Liam Carter, "Samuel Ortega" next to Samuel Ortiz and Liam Carter.
    if(now.given.length&&now.family.length){
      const same=(a:string[],b:string[])=>fold(a.join(' '))===fold(b.join(' ')),kin=people.filter(({who})=>who.given.length&&same(who.family,now.family)),namesake=people.filter(({who})=>who.family.length&&same(who.given,now.given))
      const far=({who}:typeof everyone[number])=>distance(fold(who.given.join(' ')),fold(now.given.join(' '))),close=[...kin].sort((a,b)=>far(a)-far(b)),alike=close.length&&far(close[0])<3&&Math.min(close[0].who.given.join('').length,now.given.join('').length)>4&&(close.length<2||far(close[1])>far(close[0])+1)?close[0]:undefined
      const one=alike&&!namesake.length?alike:namesake.length===1&&!kin.length?namesake[0]:undefined
      if(one&&!guessed.includes(one.name))return {options:[{...option(one),...(wish.sure?{}:{guess:true})}],known}
    }
  }
  if(foreign)return {options:[],known:false}
  // In "Recommendation for Dana Levi" the name is Dana Levi, and so it is when she is named again and again and everyone else once. Otherwise the answer asks.
  const titled=({name}:typeof everyone[number])=>find(name,{title:doc.title,body:''}).length>0,times=({who}:typeof everyone[number])=>rename(parts(doc),who,who).reduce((sum,found)=>sum+found.changes.length,0)
  const words=fold(seen).match(/\p{L}+(?:['"-]\p{L}+)*/gu)??[],mentions=({who}:typeof everyone[number])=>Math.max(...[...who.given.slice(0,1),...who.family.slice(-1)].map(part=>words.filter(word=>word===fold(part)||hebrewText(part)&&word.endsWith(fold(part))&&/^[ולבמכש]{1,3}$/u.test(word.slice(0,-part.length))).length)),signs=({name}:typeof everyone[number])=>!!close&&find(name,doc).every(place=>place.part===1&&place.start>close.start)
  const inTitle=people.filter(titled),strange=strangers(text,everyone.map(item=>item.name)),often=inTitle.length?[]:people.filter(item=>times(item)>2&&people.every(other=>other===item||mentions(other)<2)),about=inTitle.length?inTitle:strange?[]:often
  const main=!wish.role&&wish.sure&&wish.named&&about.length===1&&about[0].who.given.length&&!guessed.includes(about[0].name)?about:undefined
  // Somebody no list knows may be meant, and "her name" is not the name of the person who signs.
  const unclear=!main&&(related||apart||!inTitle.length&&strange||!!wish.her&&people.length===1&&signs(people[0]))
  const own=(place:Place&{label?:string})=>ownBlank.test((place.label??place.text).replace(/^\\?\[|\\?\]$|:.*$/gu,'').trim())
  const open=openPlaces(doc,inside=>ownBlank.test(inside.trim())||nameBlank.test(inside)&&!noPerson.test(inside)).concat(lineToFill(doc,label=>anyBlank.test(label.trim())||ownBlank.test(label.trim())&&!/signature|חתימ/iu.test(label)))
    .filter(place=>(!wish.title||place.part===0)&&!(wish.her&&own(place))&&!(people.some(item=>item.who.given.length||wish.verb==='fix')&&(wish.all||wish.named&&wish.verb!=='add')&&wish.place!=='blank'))
  const empty=[...new Map(open.map(place=>[fold(blankLabel(place)),place])).values()].map((first):Option=>{
    const places=open.filter(place=>fold(blankLabel(place))===fold(blankLabel(first))),name=blankLabel(first),line=shown(parts(doc)[first.part],first)
    return {row:q(name)+(line===name?'':': '+q(line)),name,line,open:true,...(unclear&&wish.named&&wish.verb!=='add'&&wish.place!=='blank'?{guess:true}:{}),answer:()=>fill(places,wish.now,doc,say)}
  })
  const signed=close&&!close.below.some(line=>line.text.trim())&&!open.some(own)&&!wish.title&&!wish.all&&!wish.her&&!wish.place&&(wish.verb==='add'||!wish.sure)
  const under:Option[]=signed?[{row:t('under '+q(close.text),'מתחת ל'+q(close.text)),name:close.text,line:close.text,open:true,answer:()=>sign({kind:'sign',name:wish.now,he:wish.he},doc,say)}]:[]
  const others=main??(wish.her&&people.some(item=>!signs(item))?people.filter(item=>!signs(item)):people),persons=wish.place==='blank'||wish.extra?[]:others.map(item=>({...option(item),...(unclear?{guess:true}:{})}))
  return {options:[...(persons.some(item=>!item.doubt)||!empty.length&&!under.length?persons:[]),...empty,...under],known}
}
/** Which of the dates, amounts or numbers "the date" can be. */
// "RSVP by May 1", "תשובות עד ה-1 במאי"
const reply=/^(?:rsvps?|repl(?:y|ies)|answers?|answering|respond|responses?|confirm|confirmations?|register|registration|sign-?ups?|guests?|people|everyone|everybody|need|ה?תשוב(?:ה|ות)|תודיעו|להודיע|אישורי?|לאשר|ה?הרשמה|להירשם|ה?אורחים|כולם|מגיעים|צריכים)$/u
const priced=/(?<!\p{L})(?:price|cost|fee|charge(?!d)|admission|entrance|entry|ticket|rent|total|amount|sum)|מחיר|עלות|עולה|(?<!\p{L})[ובלהמש]{0,2}דמי(?!\p{L})|כניסה|כרטיס|סכום|סה["״]כ|לתשלום|שכר|שכירות/iu
function valuePlaces(wish:Wish&{kind:'new'},doc:Doc,say:Say):{options:Option[],known:boolean}{
  const {t,q}=say,all=allValues(doc).filter(place=>!wish.title||place.part===0),none={options:[],known:false}
  const value=valuesIn(wish.now)[0]??{type:wish.what as ValueType,start:0,end:wish.now.length,text:wish.now,key:wish.now.replace(/\D/gu,'')}
  const about=(place:Found)=>wish.topic.every(word=>shares([stem(fold(word))],topics(place.line))),different=(list:Found[])=>list.filter((place,i)=>list.findIndex(item=>item.key===place.key)===i)
  const same=all.filter(place=>place.type===wish.what&&(wish.what!=='number'||(!wish.unit||!!place.unit&&sameUnit(place.unit,wish.unit))&&/^\d/u.test(place.text)===/^\d/u.test(wish.now)))
  let fits=same.filter(about),loose=false
  // "Update my friend's number" with one number in the text, which may be of somebody else: the answer asks.
  if(!fits.length&&wish.topic.length&&different(same).length===1){
    const head=topics(doc.title)
    if(wish.change&&wish.verb!=='add'||wish.topic.every(word=>occasion.test(word)||wish.place==='deadline'&&reply.test(word)||shares([stem(fold(word))],head))){fits=same;loose=true}
  }else if(!fits.length&&wish.topic.length&&(wish.named&&wish.change||wish.place==='deadline'&&wish.topic.every(word=>reply.test(word)))&&wish.verb!=='add'&&different(same).length<7){fits=same;loose=true}
  const wide=fits.length
  // "Change it to 88231" next to 88213, with its digits in another order
  const twins=wish.said?all.filter(place=>/^(?:number|money|phone)$/u.test(place.type)&&!place.unit&&alike(place.key,value.key)):[]
  if(different(twins).length===1)fits=twins
  // The only amount of a letter need not be the rent. When its line does not say so, the answer asks.
  let doubt=false
  if(wish.about){
    const named=fits.filter(place=>amountFor(place.line).some(name=>wish.about!.includes(name)))
    fits=named.length?named:fits.filter(place=>!amountFor(place.line).length);doubt=!named.length
  }else if(wish.what==='money'&&!/amount|סכום/iu.test(wish.noun??''))doubt=fits.some(place=>amountFor(place.line).some(name=>name!=='rent'&&name!=='fee'))||!!wish.told&&!!wish.noun&&!fits.some(place=>priced.test(place.line))
  // "Change the price" next to "Total price: $1,000" and three other amounts. "Price per hour" is a second place.
  if(wish.noun&&!wish.about&&wish.place!=='total'&&different(fits).length>1){
    const called=topics(wish.noun),named=fits.filter(place=>shares(called,topics(place.line))||totalLine.test(place.line))
    if(named.some(place=>shares(called,topics(place.line))))fits=named
  }
  if(wish.place==='total'){
    const sums=fits.filter(place=>totalLine.test(place.line))
    fits=sums.length?sums:different(fits).length===1?fits:[];doubt||=!sums.length&&!/cost|עולה/iu.test(wish.noun??'')
  }
  if(wish.place==='start'&&wish.what!=='time'){
    const from=fits.filter(place=>/(?<!\p{L})(?:from|starting|beginning|since|as of|starts?(?: on)?|begins?(?: on)?|opens?(?: on)?)(?: the)? $|(?<!\p{L})(?:החל )?מ(?:ה)?-?$/iu.test(parts(doc)[place.part].slice(0,place.start)))
    if(from.length)fits=from
    else doubt=true
  }else if(wish.place==='start'){
    const first=fits.filter(place=>/(?<!\p{L})(?:start|begin|open|from|when|doors)|(?<!\p{L})[ושה]?(?:מתחיל|[תי]תחיל|התחל|תחיל|נפתח|פתיח|מתי|החל מ)/iu.test(place.line))
    if(first.length)fits=first
    else doubt=true
  }
  if(wish.place==='deadline'){
    const until=fits.filter(place=>/(?<!\p{L})(?:by|until|till|before|no later than|due(?: on| by)?|deadline(?: is|:)?)(?: the)? (?:\p{L}+,? )?$|(?<!\p{L})(?:עד|לפני|לא יאוחר מ)(?: ה?יום [א-ת']+,?)? ?(?:[לה]{1,2}-?)?$|(?<!\p{L})from [^.\n]{3,26} to $/iu.test(parts(doc)[place.part].slice(0,place.start)))
    if(until.length)fits=until
    else doubt=true
    // "Valid until" is not the day by which somebody has to pay.
    if(wish.valid){
      const lasting=fits.filter(place=>/(?<!\p{L})(?:valid|expir|in effect|effective)|תוקף|(?<!\p{L})תקפ?ף?(?:ה|ים|ות)?(?!\p{L})/iu.test(place.line))
      if(lasting.length)fits=lasting
      else doubt=true
    }
  }
  if(wish.mine){
    const owner=(place:Found)=>ownerOf(parts(doc)[place.part],place)
    fits=fits.filter(place=>owner(place)!=='other')
    if(['phone','email'].includes(wish.what)){
      const mine=fits.filter(place=>owner(place)==='me')
      if(mine.length&&fits.every(owner))fits=mine
      else doubt||=fits.some(place=>owner(place)==='unsure')
    }
  }
  const known=all.some(place=>place.type===wish.what&&place.key===value.key&&(loose||about(place))),blank=blanks[wish.what as Fact]
  const open=blank&&!wish.topic.length&&!(fits.length&&wish.verb==='fix')?openPlaces(doc,inside=>blank.test(inside)&&!foreign.test(inside)).concat(lineToFill(doc,label=>blank.test(label)&&!foreign.test(label))).filter(place=>!wish.title||place.part===0):[]
  if(wish.place==='blank')fits=[]
  else if(!fits.length&&!open.length)return {...none,known}
  const narrowed=fits.length<wide&&!['phone','email'].includes(wish.what)
  const options=different(fits).filter(place=>place.key!==value.key).map((first):Option=>{
    const places=fits.filter(place=>place.key===first.key),line=shown(parts(doc)[first.part],first),name=first.type==='day'&&hebrewText(first.text)&&first.text!=='שבת'?'יום '+first.text:first.text
    return {row:name+(line===name?'':': '+q(line))+(places.length>1?t(' ('+places.length+' places)',' ('+places.length+' מקומות)'):''),name,line,now:(name.startsWith('יום ')?'יום ':'')+writtenLike(value,first).replace(/^יום /u,''),...(loose||doubt&&!wish.topic.length?{doubt:true}:{}),answer:all=>values({kind:'values',pairs:[{was:first,now:value}],lead:'',command:true,...(all||!narrowed&&!wish.topic.length?{all:true}:{only:places}),he:wish.he},doc,say)}
  })
  const empty=open.length?[...new Map(open.map(place=>[fold(blankLabel(place)),place])).values()].map((first):Option=>{
    const places=open.filter(place=>fold(blankLabel(place))===fold(blankLabel(first))),name=blankLabel(first),line=shown(parts(doc)[first.part],first)
    return {row:q(name)+(line===name?'':': '+q(line)),name,line,open:true,answer:()=>fill(places,wish.now,doc,say)}
  }):[]
  return {options:[...options,...empty],known}
}
// "Change the name to Noa Cohen" does not say the old name. One place that fits is enough.
// With two the answer lists them, and a reply such as "2" chooses.
function fresh(wish:Wish&{kind:'new'},doc:Doc,say:Say,pick?:Pick):Answer|undefined{
  const {t,q,nothing,bullets}=say
  if(wish.what==='name'&&wish.place==='signature')return sign({kind:'sign',name:wish.now,...(!wish.sure?{unsure:true as const}:{}),...(wish.part?{part:wish.part}:{}),he:wish.he},doc,say)
  const {options,known}=wish.what==='name'?namePlaces(wish,doc,say):valuePlaces(wish,doc,say),[one]=options
  if(!one||known&&!wish.sure)return known?{refuse:t(nothing+'. The document already says '+q(wish.now)+'.',nothing+'. במסמך כבר כתוב '+q(wish.now)+'.')}:undefined
  if(options.length===1){
    if(pick||one.open&&!one.guess||wish.sure&&!one.doubt&&!one.guess&&!known)return one.answer(!!pick?.all,pick)
    const line=one.line,next=one.now??wish.now
    return {refuse:(known?t(nothing+'. The document already says '+q(next)+', and it also says '+q(line)+'.',nothing+'. במסמך כבר כתוב '+q(next)+', וכתוב בו גם '+q(line)+'.'):t(nothing+', because I am not sure what is meant. The document says '+q(line)+'.',nothing+', כי לא ברור לי מה הכוונה. במסמך כתוב '+q(line)+'.')).replace(/([.!?])([”"])\.$/u,'$1$2')+
      t(' If '+q(one.name)+' should become '+q(next)+', write '+q('yes')+'.',' אם צריך לשנות את '+q(one.name)+' ל'+q(next)+', כתבו '+q('כן')+'.')}
  }
  const chosen=pick?.all?options:pick?.at?pick.at.flatMap(at=>options.at(at)??[]):pick?.text?options.filter(item=>fold(item.name).includes(fold(pick.text!))):[]
  if(chosen.length){
    const answers=chosen.map(item=>item.answer(false)).filter(answer=>answer!==undefined),refused=answers.find(answer=>'refuse' in answer)
    if(refused||!answers.length)return refused
    const good=answers.flatMap(answer=>'edits' in answer?[answer]:[]),left=good.map(answer=>answer.left).filter(Boolean).join(' ')
    return {edits:good.flatMap(answer=>answer.edits),say:good.map(answer=>answer.say).join(' '),...(left?{left}:{})}
  }
  return {refuse:t(nothing+', because I cannot tell which place you mean:',nothing+', כי לא ברור לאיזה מקום הכוונה:')+bullets(options.slice(0,6).map(item=>item.row))+(options.length>6?t('There are '+(options.length-6)+' more. ','ויש עוד '+(options.length-6)+'. '):'')+
    t('Write the number of the right place, for example '+q('1')+'.','כתבו את המספר של המקום הנכון, למשל '+q('1')+'.')}
}
/** "Replace [Your Full Name] with Noa Levi" */
function blank(wish:Wish&{kind:'blank'},doc:Doc,say:Say):Answer|undefined{
  const {t,q,nothing}=say,key=(text:string)=>fold(text).replace(/\s+/gu,' ').trim(),open=openPlaces(doc,inside=>key(inside)===key(wish.inside))
  return open.length?fill(open,wish.now,doc,say):{refuse:t(nothing+', because '+q('['+wish.inside+']')+' is not in the document.',nothing+', כי '+q('['+wish.inside+']')+' לא מופיע במסמך.')}
}

/** "Change the phone number" without the new one */
function open(wish:Wish&{kind:'open'},doc:Doc,say:Say):Answer|undefined{
  const {t,q,nothing}=say,noun=names[wish.what],there=wish.what==='name'?peopleIn(parts(doc)):wish.what==='address'?addresses(doc):allValues(doc).filter(place=>place.type===wish.what),old=wish.was?valuesIn(wish.was)[0]:undefined
  // "Change the number" can be about the guests as well.
  if(!there.length&&(wish.what==='number'||wish.what==='percent'||wish.mine))return
  // "My old number was 555-0170", and the document has another one.
  if(old&&!allValues(doc).some(item=>sameValue(old,item)||item.type==='phone'&&item.key.replace(/^0/u,'')===old.key.replace(/^0/u,'')))
    return {refuse:t(nothing+', because '+q(wish.was!)+' is not in the document.',nothing+', כי '+q(wish.was!)+' לא מופיע במסמך.')}
  if(wish.what==='name'&&wish.was&&!find(wish.was,doc).length)return {refuse:t(nothing+', because '+q(wish.was)+' is not in the document.',nothing+', כי '+q(wish.was)+' לא מופיע במסמך.')}
  const sample=t({phone:'555-0188',email:'name@example.com',address:'25 Oak Street',date:'March 12',time:'14:30',day:'Tuesday',money:'$900',percent:'10%',number:'12',name:'Noa Cohen'}[wish.what],{phone:'050-7654321',email:'name@example.com',address:'רחוב האלון 25',date:'12 במרץ',time:'14:30',day:'יום שלישי',money:'900 ש"ח',percent:'10%',number:'12',name:'נועה כהן'}[wish.what])
  if(wish.what==='name'&&wish.mine)return {refuse:t(nothing+', because you did not say the new name. Write for example: '+q('My name is Noa Levi')+'.',nothing+', כי לא כתבתם מה השם החדש. כתבו למשל: '+q('השם שלי נועה לוי')+'.')}
  const the={phone:'מספר הטלפון',email:'כתובת המייל',address:'הכתובת',date:'התאריך',time:'השעה',day:'היום',money:'הסכום',percent:'האחוז',number:'המספר',name:'השם'}[wish.what],added=/^(?:email|time|address)$/u.test(wish.what)?' החדשה':' החדש'
  return {refuse:t(nothing+', because you did not say the new '+noun[0]+'. Write for example: '+q('Change the '+noun[0]+' to '+sample)+'.',nothing+', כי לא כתבתם מה '+the+added+'. כתבו למשל: '+(/"/u.test(sample)?'לשנות את '+the+' ל-'+sample:q('לשנות את '+the+' ל'+(/^\p{Script=Hebrew}/u.test(sample)?'':'-')+sample))+'.')}
}

const answerTo=(wish:Wish,doc:Doc,say:Say,pick?:Pick)=>wish.kind==='open'?open(wish,doc,say):wish.kind==='new'?fresh(wish,doc,say,pick):wish.kind==='blank'?blank(wish,doc,say):wish.kind==='sign'?sign(wish,doc,say):wish.kind==='fact'?fact(wish,doc,say,pick)??(wish.other?fresh({kind:'new',...wish.other,...(wish.title?{title:true}:{}),he:wish.he},doc,say,pick):undefined):wish.kind==='person'?person(wish,doc,say,pick):wish.kind==='phrase'?phrase(pick?.all?{...wish,all:true}:wish,doc,say,pick):values(wish,doc,say,pick)

/** `pairs` are the old and the new wording of every place. */
/** `open` means that something else in the text may have to change too, such as the total. */
export type Corrected={doc?:Doc,content:string,pairs?:{was:string,now:string}[],open?:boolean}
/** ד"ר and ד״ר, O'Brien and O’Brien: the new words use the marks of the document. */
function marks(doc:Doc){
  const text=doc.title+'\n'+doc.body,only=(a:RegExp,b:RegExp)=>a.test(text)&&!b.test(text)
  const double=only(/[א-ת]״[א-ת](?![א-ת])/u,/[א-ת]"[א-ת](?![א-ת])/u)?'״':'"',single=only(/[א-ת]׳/u,/[א-ת]'/u)?'׳':"'",apostrophe=only(/[a-z]’[a-z]/iu,/[a-z]'[a-z]/iu)?'’':"'"
  return (value:string)=>value.replace(/(?<=[א-ת])["״](?=[א-ת](?![א-ת]))/gu,double).replace(/(?<=[א-ת])['׳]/gu,single).replace(/(?<=[a-z])['’](?=[a-z])/giu,apostrophe)
}
function correct(asked:Wish[],doc:Doc,he:boolean,said:string[]=[],pick?:Pick):Corrected|undefined{
  const style=marks(doc),wishes=JSON.parse(JSON.stringify(asked),(_,value:unknown)=>typeof value==='string'?style(value):value) as Wish[]
  const say=answers(he,said),done:string[]=[],left:string[]=[],refused:string[]=[],pairs:{was:string,now:string}[]=[]
  let now=doc
  for(const wish of wishes){
    const answer=answerTo(wish,now,say,pick)
    if(!answer)return
    if('refuse' in answer){refused.push(answer.refuse);continue}
    pairs.push(...answer.edits.map(edit=>({was:parts(now)[edit.part].slice(edit.start,edit.end),now:edit.now})))
    now=changedDoc(now,answer.edits);done.push(answer.say)
    if(answer.left)left.push(answer.left)
  }
  if(!done.length)return {content:refused.join('\n\n')}
  // With two changes in one message "Tom Levi is as before" may no longer be true.
  const notes=left.map(note=>note.replace(/(?<=^|\. )[“"]([^”"]{2,40})[”"] (?:is as before|נשאר כמו שהיה)\.\s?/gu,(whole,name:string)=>find(name,doc).length&&find(name,now).length?whole:'').trim()).filter(Boolean)
  // The new words may not turn a line into a heading or a list.
  const shape=(text:string)=>{try{return writingBlocks(text).map(block=>block.kind).join()}catch{return ''}}
  const signed=wishes.some(wish=>wish.kind==='sign')
  if(doc.title&&!now.title.trim()||now.title.length>180||!signed&&shape(now.body)!==shape(doc.body)||!shape(now.body)||now.title===doc.title&&now.body===doc.body)return
  const open=refused.length>0||notes.length>0&&wishes.some(wish=>wish.kind==='values'||wish.kind==='fact'||wish.kind==='new'&&wish.what!=='name')
  return {doc:now,pairs,...(open?{open}:{}),content:[done.join(' '),say.t('Nothing else was changed, and the earlier version is saved.','שום דבר אחר לא השתנה, והגרסה הקודמת שמורה.'),...notes].join(' ')+(refused.length?'\n\n'+refused.map(text=>text.replace(say.nothing+',',say.t('One thing is still open',"דבר אחד עדיין פתוח")+',')).join('\n\n'):'')}
}

const choice:[RegExp,Pick][]=[
  [/^(?:yes|yep|yeah|yup|right|exactly|correct|sure|ok|okay|do it|go ahead|please do)(?:,? (?:please|thanks|thank you|do it|do that|change it|that one|exactly|right|correct|go ahead|i mean that|that's right|it should))*$/iu,{yes:true}],
  [/^(?:כן|נכון|בדיוק|אוקיי?|בסדר|סבבה|יאללה|בטח)(?:,? (?:בבקשה|תודה|תשנה|תשני|לשנות|תשנה את זה|תשני את זה|זה|נכון|בדיוק|לזה הכוונה|לזה התכוונתי))*$/u,{yes:true}],
  [/^(?:yes,? |ok,? )?(?:both(?: of them| places)?|all(?: of them| places)?|everywhere|in (?:both|all)(?: places)?|(?:and )?(?:in )?(?:there|that one|the other(?: one| place)?) too|also there|there as well|(?:change )?(?:that|it) too)$/iu,{all:true}],
  [/^(?:כן,? )?(?:ב?שניהם|ב?שתיהן|ב?כולם|ב?כולן|ב?כל המקומות|בכל מקום|ו?גם שם|ו?גם את זה|ו?גם הוא|ו?גם היא|את שניהם|את כולם|תשנה גם שם|תשני גם שם)$/u,{all:true}],
  [/^(?:only |just )?(?:in )?(?:the )?(?:first|1st|upper|top)(?: one| place| number)?$/iu,{at:[0]}],[/^(?:only |just )?(?:in )?(?:the )?(?:second|2nd)(?: one| place| number)?$/iu,{at:[1]}],[/^(?:only |just )?(?:in )?(?:the )?(?:third|3rd)(?: one| place| number)?$/iu,{at:[2]}],[/^(?:only |just )?(?:in )?(?:the )?(?:last|lower|bottom)(?: one| place| number)?$/iu,{at:[-1]}],
  [/^(?:רק )?(?:את |ב)?ה?(?:ראשון|ראשונה)$/u,{at:[0]}],[/^(?:רק )?(?:את |ב)?ה?(?:שני|שנייה|שניה)$/u,{at:[1]}],[/^(?:רק )?(?:את |ב)?ה?(?:שלישי|שלישית)$/u,{at:[2]}],[/^(?:רק )?(?:את |ב)?ה?(?:אחרון|אחרונה)$/u,{at:[-1]}],
]
/** "Yes", "do it", "כן" */
export const agrees=(message:string)=>picked(message,'')?.yes===true
/** "Both", "the first one" and "only 2" answer the question which place is meant. */
function picked(message:string,answer:string):Pick|undefined{
  const text=plain(message).replace(/[\s.!]+$/u,'').replace(/,? (?:please|בבקשה)$/iu,'')
  const found=choice.find(([words])=>words.test(text))?.[1]
  if(found)return found
  // "2" is the second row of the list, never the number two in one of its rows.
  const rows=answer.match(/^\d\. /gmu)?.length??0
  if(/^(?:(?:yes|ok|כן),? )?(?:(?:only|just|change|also|and|in|the|places?|numbers?|no\.?|nr\.?|rows?|lines?|רק|גם|ו?את|ב?מקום|ב?מקומות|ב?מספר|ב?מספרים|ב?שורה|ב?שורות|תשנה|תשני|שנה|שני) )*ב?-?#?\d\.?(?:(?:,| and| &|,? ו-?| ו-?|,? גם)? ?#?\d\.?)*(?: (?:too|as well|only|בלבד|גם))?$/iu.test(text)&&rows){
    const at=[...new Set(text.match(/\d/gu)!.map(Number))]
    return at.every(row=>row>0&&row<=rows)?at.length===rows?{all:true}:{at:at.map(row=>row-1)}:undefined
  }
  // "Dana Levi" and "the brackets" name the row itself.
  const named=rows?[...answer.matchAll(/^\d\. (?:["“]([^"”\n]+)["”]|([^:\n]+))/gmu)].findIndex(m=>fold(m[1]??m[2]).replace(/[\[\]]/gu,'').trim()===fold(text).replace(/["“”[\]]/gu,'').trim()):-1
  if(named>=0)return {at:[named]}
  const values=valuesIn(text)
  return values.length===1&&/^(?:the |it's |ה|את |זה )?[^\p{L}]*$/iu.test(text.replace(values[0].text,''))?{text:values[0].text}:undefined
}

/** `earlier` is the request before this one with the answer to it, for "both" and "there too". `before` is the document as it was then. `said` are all messages of the person. */
export function correction(message:string,doc:Doc,he:boolean,earlier?:{request:string,answer:string,changed:boolean,before?:Doc},said:string[]=[]):Corrected|undefined{
  message=unquoted(message)
  const known=knownIn(doc),refused=!!earlier&&!earlier.changed&&/^(?:I did not change anything|לא שיניתי כלום)/u.test(earlier.answer),pick=earlier&&picked(message,earlier.answer)
  // "Dana Levi" after a list with Dana Levi chooses this row.
  const listed=!!earlier&&/One thing is still open|דבר אחד עדיין פתוח/u.test(earlier.answer),wishes=(refused||listed)&&pick?.at?undefined:readCorrections(message,known)
  // After "you did not say the new phone number" the number alone is the answer.
  const missing=refused&&/because you did not say the new |כי לא כתבתם מה /u.test(earlier.answer)?readCorrections(earlier.request,known):undefined,open=missing?.length===1&&missing[0].kind==='open'?missing[0]:undefined
  const place=plain(message).replace(/[\s.!]+$/u,'').trim()
  if(open?.what==='address'&&addressLike(place)&&!/(?:address|כתובת)/iu.test(place))return correct([{kind:'fact',what:'address',now:place,mine:false,topic:'',he}],doc,he,said)
  if(wishes){
    const [wish]=wishes
    if(wishes.length===1&&wish.kind==='new'&&!wish.sure&&open?.what===wish.what)return correct([{...wish,sure:true,named:true}],doc,he,said)
    // "The date is wrong", and an earlier message says what it should be. The model sees that message.
    if(wishes.some(item=>item.kind==='open'&&item.says&&!item.was&&(item.what==='name'?peopleIn(said).some(name=>!find(name,doc).length):item.what==='address'?addresses({title:'',body:said.join('\n')}).some(place=>!find(place.text,doc).length):
      said.flatMap(valuesIn).some(value=>value.type===item.what&&!allValues(doc).some(place=>sameValue(value,place))))))return
    return correct(wishes,doc,he,said)
  }
  if(!earlier||!pick)return
  // "If it should, write: “Noa Cohen instead of Dana Levi”." A yes means this.
  const command=pick.yes&&refused?earlier.answer.match(/ (?:write|כתבו): (.+?)\.?$/u)?.[1].replace(/^[“"]([^“”"]+)[”"]$/u,'$1'):undefined
  if(command){
    const meant=readCorrections(command,known)
    return meant&&correct(meant,doc,he,said)
  }
  // After a changed name nobody can tell any more whose "Dana" is left, so this starts from the text before it.
  const base=earlier.changed&&earlier.before,names=base?knownIn(base):known
  // After "1" only the answer says what was changed.
  const shown1=earlier.changed?earlier.answer.match(/^(?:I changed “(.+?)” to “(.+?)”|שיניתי את "(.+?)" ל"(.+?)")/u):undefined
  const before=readCorrections(earlier.request,names)??(shown1?readCorrections(shown1[1]?shown1[2]+' instead of '+shown1[1]:shown1[4]+' במקום '+shown1[3],names):undefined)
  // "Change the date to March 12 and the time to 19:00": one is done, and the list asks about the other.
  if(before&&before.length>1&&earlier.changed&&/One thing is still open|דבר אחד עדיין פתוח/u.test(earlier.answer)){
    const say=answers(he),rows=(text:string)=>text.match(/^\d\. .+$/gmu)?.join('\n')
    const still=before.filter(wish=>{const answer=answerTo(wish,doc,say);return !!answer&&'refuse' in answer&&!!rows(answer.refuse)&&rows(answer.refuse)===rows(earlier.answer)})
    return still.length===1&&!pick.yes?correct(still,doc,he,said,pick):undefined
  }
  if(before?.length===1&&/^(?:person|new)$/u.test(before[0].kind)&&earlier.changed)return (pick.all||pick.at&&before[0].kind==='person')&&base&&/there too|everywhere|גם שם|בכל מקום/u.test(earlier.answer)?correct(before,base,he,said,pick):undefined
  if(before?.length!==1||earlier.changed&&!(pick.all&&/there too|everywhere|גם שם|בכל מקום/u.test(earlier.answer))||!earlier.changed&&!refused||pick.yes&&!/“yes”|"כן"/u.test(earlier.answer))return
  return correct(before,doc,he,said,pick)
}

// I said "it is for Noa Cohen, not Dana Levi". The person says it once more.
const own=/^(?:(?:but|no|hey|again|אבל|לא|שוב)[, ]+)*(?:i (?:already |just )?(?:said|told you|meant)|(?:כבר )?(?:אמרתי|התכוונתי)(?: לך| לכם| כבר)*)[:,]? "([^"\n]{5,200})"[.!]*$/iu
// He said "it is for Noa Cohen, not Dana Levi" and everybody laughed.
const speaks='(?:said|says|told|tells|wrote|writes|texted|emailed|shouted|joked|answered|replied|thought|thinks?|claimed|claims|insisted|insists|mentioned|אמר(?:ה|ו|תי|נו)?|אומר(?:ת|ים)?|כתב(?:ה|ו|תי)?|כותב(?:ת)?|צעק(?:ה|ו)?|ענ(?:ה|תה|ו)|טוענ(?:ת|ים)|טוען|טענ(?:ה|ו)|טען|סיפר(?:ה|ו)?|חשב(?:ה|ו)?|חושב(?:ת)?)(?!\\p{L})'
const order='(?!(?:please|write|add|put|change|replace|include|insert|make|let|can|could|would|בבקשה|תכתוב|תכתבי|תוסיף|תוסיפי|תשנה|תשני|תחליף|תחליפי|שנה|הוסף)(?!\\p{L}))'
const told=new RegExp('^'+order+'[^"\\n]{1,60}?(?<!\\p{L})'+speaks+'[^"\\n]{0,30}"(?<said>[^"\\n]{5,200})"|^"(?<first>[^"\\n]{5,200})",? '+order+'(?:[^"\\n]{1,40}? )?'+speaks,'iu')
const itself=/^(?:(?:but|and|now|so|here|there|אבל|עכשיו|כאן|פה|שם) )*(?:it|this|that|you|(?:the|this|my|your) (?:\p{L}+ )?(?:letter|document|text|notice|invitation|e-?mail|draft|message|note|offer|invoice|report|title|heading|page|list|file|first|second|last)|ב?(?:מכתב|מסמך|טקסט|הודעה|הזמנה|מייל|כותרת|הצעה|חשבונית)|ה(?:מכתב|מסמך|טקסט|הודעה|הזמנה|מייל|כותרת|הצעה|חשבונית)|כתבת|רשמת|אמרת|כתוב|רשום)(?!\p{L})/iu
// So please change it.
const wanted=/(?<!\p{L})(?:change|fix|correct|update|adjust|תשנ[הי]|תתקנ?[ין]?|תעדכנ?[ין]?|לשנות|לתקן|לעדכן|תקנ?[ין]|שנ[הי])(?!\p{L})/iu,unsure=/\?|(?<!\p{L})(?:not|never|no|if|whether|should|\p{L}+n't|לא|אל|בלי|אין|אם|האם)(?!\p{L})/iu
/** What somebody else said changes nothing by itself. The answer names the words that would change it. */
export function reported(message:string,doc:Doc,he:boolean):Corrected|undefined{
  const text=plain(message),mine=text.match(own)?.[1]
  if(mine)return correction(mine,doc,he)
  const found=text.match(told),quote=found?.groups!.said??found?.groups!.first
  // It says "call me at 555-0142" but my number is 555-0188. This is about the document itself, and the end says what is right.
  if(!found||!quote||itself.test(text))return
  const rest=text.slice(found[0].length),result=!/\?/u.test(rest)&&/\d|(?<!\p{L})(?:should|must|has to|needs to) (?:be|say|read)(?!\p{L})|(?<![א-ת])(?:צריכ?ה?|צריך|אמורה?) (?:להיות|להיכתב)(?![א-ת])/iu.test(rest)?undefined:correction(quote,doc,he)
  if(!result?.doc)return result
  if(wanted.test(rest)&&!unsure.test(rest))return result
  const {t,q,nothing,example}=answers(he),[,enWas,enNow,heWas,heNow]=result.content.match(/^(?:I changed “(.+?)” to “(.+?)”|שיניתי את "(.+?)" ל"(.+?)")/u)??[],was=enWas??heWas,now=enNow??heNow
  return {content:nothing+(was?t(', because I am not sure that the document should say '+q(now)+' instead of '+q(was)+'. If it should, write: '+example(now,was)+'.',', כי לא בטוח שבמסמך צריך להיות כתוב '+q(now)+' במקום '+q(was)+'. אם כן, כתבו: '+example(now,was)+'.'):
    t(', because I am not sure that the document should change.',', כי לא בטוח שהמסמך צריך להשתנות.'))}
}
