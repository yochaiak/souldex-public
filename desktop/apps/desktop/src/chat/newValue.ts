import {addressPattern,hebrewDay,roads,streetNamed,valuesIn,type Value} from './factValues'
import {familyName,firstName,ordinaryWord} from './firstNames'
import {capitals,fold,hebrewText,isPerson,isTitle,light,newName,onlyName} from './personName'

// Reads a message that names only the new value: "change it to December 29", "the
// rent is 4,200", "update phone num to 050-7654321", "noa cohen". Every word has to
// be known here or stand next to the value in the document. With one other word, as
// in "my friend's number" or "an appointment on May 3", the message goes to the model.

export type Kind='phone'|'email'|'date'|'time'|'day'|'money'|'percent'|'number'|'name'
export type NewValue={what:Kind,now:string,
  /** "guests" in "25 guests" */
  unit?:string,
  /** The words name the kind of thing: "the rent", "the date", "her name". */
  named?:boolean,
  /** Not in "0507654321" and "it is December 29", which do not say that something should change. */
  sure:boolean,mine:boolean,
  /** "my name", "at the bottom", "the brackets", "the total", "the deadline" and "it starts" say which place is meant. */
  place?:'signature'|'blank'|'total'|'deadline'|'start',
  /** "Put" can fill an empty place, and "fix" needs something that is wrong. "Add Noa Levi" replaces nobody. */
  verb?:'add'|'fix',extra?:true,
  /** "The first name" leaves the family name. */
  part?:'first'|'last',
  /** A number alone can be a price. `said` tells that the message asks for a change. */
  said?:true,
  /** "valid until" */
  valid?:true,
  /** "The price is $15" tells something, "change the meeting day" asks for a change. */
  told?:true,change?:true,
  /** "her name" is not the name of the person who writes, and "my daughter" has to be in the document. */
  her?:true,kin?:true,
  /** "cat" in "the cat's name is Simba" */
  role?:string,
  /** "My sister", "our dog": this may be somebody the text does not name. */
  ours?:true,
  /** What an amount can be for, "rent", and the word for it in the message, "price". */
  about?:string[],noun?:string,
  /** Words that must stand in the sentence of the document as well. */
  topic:string[],all?:boolean}

const documents='(?:letter|document|text|schedule|doc|program(?:me)?|listing|advert|notice|invitation|invite|file|invoice|e-?mail|draft|page|flyer|poster|sign|report|offer|note|message|card|announcement|agreement|contract|form|list|pdf|doc|recommendation|line|sentence|paragraph|part|spot|place)'
const hebrewDocuments='(?:מכתב|מסמך|טקסט|הודעה|הזמנה|קובץ|חשבונית|דף|מייל|טיוטה|דוח|הצעה|פתק|ברכה|מודעה|שלט|חוזה|טופס|רשימה|המלצה|שורה|משפט|פסקה)'
const word=(inner:string)=>new RegExp('(?<![\\p{L}\\p{N}\'"])(?:'+inner+')(?![\\p{L}\\p{N}]|[\'"-]\\p{L})','gu')

const everywhere=word('(?:through ?out|all over|across) (?:the|this|that|my|your) (?:whole )?'+documents+'|בכל ה'+hebrewDocuments+'|לאורך כל ה'+hebrewDocuments)
const inDocument=word('(?:in|on|at|of|for|into|inside) (?:the|this|that|my|your|our) (?:(?:whole|entire|current) )?'+documents+'|(?:the|this|that|my|your|our) '+documents+'(?= (?:is|should|must|has|needs|to))|(?:ב|של ה|ב?תוך ה)'+hebrewDocuments+'(?: הזה| הזאת| הזו)?')
const bottomWords=word('(?:(?:at|on|to|in|near) )?(?:the )?(?:very )?(?:bottom|end(?! (?:date|time|day|hour)(?!\\p{L}))|signature|signature line)(?: of (?:it|this|that|(?:the|this|my) '+documents+'))?|(?:under(?:neath)?|below|after) "?(?:(?:the )?(?:best|kind|kindest|warm|warmest|many) (?:wishes|regards|thanks)|regards|sincerely|yours|thank you|farewell|greeting)"?|under(?:neath)?(?: (?:it|this|the|my))?(?: (?:'+documents+'|signature(?: line)?|farewell|greeting|regards))?|below(?: (?:it|the '+documents+'))?|(?:as|for) (?:the |my )?(?:signature|sender|signer)|'+
  'ל?מטה|בסוף(?: ה\\p{L}+)?|(?:מ?תחת)(?: ל?\\p{L}+)?|[בכל]ה?חתימה|בתחתית(?: ה\\p{L}+)?')
const brackets=word('(?:the |those |these )?(?:(?:square|empty) )?(?:brackets?|placeholders?|blanks?|gaps?|empty (?:line|field|space|spot|place)s?)|[בל]?ה?(?:סוגריים(?: ה?(?:מרובעים|מרובעות|ריקים))?|מקום ה?ריק|שורה ה?ריקה)')
const adding=word('(?:please )?(?:add|include|sign|signed|append)(?: (?:it|this|that))?(?: (?:as|with|by|off))?|(?:ת|ל)?(?:וסיפ?י?ף?|הוסיף|הוסף|הוסיפי|חתו?ם|חתמי|חתמו)')

const acts=word([
  '(?:change|update|fix|edit|correct|adjust|revise) (?:(?:the|this|that|my|your) )?'+documents+' (?:to|so)(?: that)?(?: (?:it|say|says|read|reads|show|shows|have|has))*',
  '(?:make|be) sure(?: that)?(?: (?:it|this|that))?(?: now)?(?: (?:says?|reads?|is|shows?|has))?',
  '(?:i|we)(?: (?:want|need|wanted|needed|would like)|\'d like) (?:it|this|that)(?: (?:to (?:be|say|read|show)|as))?',
  '(?:i|we) meant(?: to (?:write|say|put))?',
  '(?:should|must|has to|have to|needs to|need to|ought to|(?:is |\'s |s )?supposed to)(?: now)?(?: (?:be|say|read|show|have))?(?: (?:changed|updated|set|moved) to)?',
  '(?:(?:has|have|was|is|got) )?(?:been )?(?:changed|updated|moved|switched|postponed|corrected|set|raised|lowered|reduced|increased) to',
  '(?:change|update|fix|correct|set|make|put|use|write|type|enter|insert|replace|swap|switch|adjust|edit|modify|amend|turn|move|rename)(?: (?:out|in|down))?',
  'say|says|read|reads|show|shows','התכוונתי(?: ל(?:כתוב|הגיד|ומר|שים|היות))?',
  '(?:lower|reduce|drop|decrease|cut|raise|increase|bring|round)(?: (?:it|this|that))?(?: (?:down|up))? to','ו?(?:תוריד[יו]?|תורידי|הורד|הוריד[יו]|להוריד|תפחית[יו]?|להפחית|תעל[היו]|להעלות|תגדיל[יו]?|להגדיל|תעגל[יו]?|לעגל)(?: את (?:זה|ה[א-ת]+(?: [א-ת]+)?))?(?= ל(?:-| |$))',
  '[וש]?(?:תשנ[היו]|לשנות|תעדכן|תעדכנ[יו]|עדכן|עדכנ[יו]|לעדכן|תחליף|תחליפ[יו]|החלף|החליפ[יו]|להחליף|תתקן|תתקנ[יו]|תקן|תקנ[יו]|לתקן|תכתוב|תכתב[יו]|כתוב|כתב[יו]|לכתוב|תרשום|תרשמ[יו]|רשום|רשמ[יו]|לרשום|תשים|תשימ[יו]|שים|שימ[יו]|לשים|תשתמש[יו]?|השתמש[יו]?|להשתמש|תיקח|תיקחי|תקח|תקח[יו]|קח|קח[יו]|תעשה|תעש[יו]|לעשות|תהפוך|תהפכ[יו]|תכניס[יו]?|הכנס|הכניס[יו]|תגיד[יו]?|תזיז[יו]?|תעביר[יו]?|תדחה|תדח[יו])',
  '[וש]?(?:צריך|צריכה|אמור|אמורה|חייב|חייבת)(?: (?:להיות|להיקרא|לומר))?(?: (?:כתוב|רשום))?|שיהיה|שתהיה|שיהיו|להיות(?: כתוב)?|(?:השתנ(?:ה|תה)|עבר(?:ה)?|נדח(?:ה|תה)|הוקדמ?ה?|התעדכנ?ה?|התעדכן)',
].join('|'))
const adds=/^\s*(?:please )?(?:put|write|type|enter|insert|use|add|fill)(?!\p{L})|(?<!\p{L})ו?(?:ת|ל)?(?:כתו?ב[יו]?|כתוב|רשו?ם|רשמ[יו]|שי[םמ][יו]?|שימ[יו]|וסיפ?[יו]?ף?|הוסיפ?[יו]?ף?|הכניס[יו]?|כניס[יו]?|מלא[יו]?)(?!\p{L})/u
const fixes=/(?<!\p{L})(?:fix|correct|wrong|incorrect|mistake|typo|error|misspelled)(?!\p{L})|(?<!\p{L})[ולב]?(?:תתקן|תתקנ[יו]|תקן|תקנ[יו]|תיקון|טעות|שגויה?|לא נכון|לא נכונה)(?!\p{L})/u
// "שנה" is a year and "שני" is two as well. At the beginning they are a request.
const firstAct=/^\s*(?:(?:בבקשה|היי|הי|אז|אופס|סליחה|נא)[, ]+)*(?:שנ[היו]|שינ[היו])(?![א-ת])/u

const nouns:[Kind,RegExp][]=[
  ['email',word('e-?mail(?: address)?|mail(?: address)?|[ושב]?[בלמכ]?ה?(?:כתובת (?:ה?אי?מייל|ה?מייל)|אי?מייל|מייל|דוא"ל|דואל)')],
  ['phone',word('(?:(?:cell|mobile|tele)?phone|telephone|cell|mobile|whatsapp|contact)(?: (?:numbers?|nums?|nr|no|info|details?))?|numbers?|nums?|nr|[ושב]?[בלמכ]?ה?(?:(?:מספר|מס\') (?:ה?(?:טלפון|נייד|פלאפון))|טלפון|נייד|פלאפון|סלולרי|מספר|מס\'|ווא?טסאפ)')],
  ['money',word('(?:(?:total|final|full|whole|asking|monthly) )?(?:prices?|amount|sum|rent|costs?|fees?|admission(?: fee)?|entry fee|entrance(?: fee)?|charge|salary|payment|deposit|budget)|totals?(?: (?:price|amount|cost|sum))?|pays?|paying|'+
    '[ושב]?[בלמכ]?ה?(?:דמי ה?(?:השתתפות|כניסה|הרשמה)|מחיר|סכום|סך|סך הכל|סך הכול|סה"כ|עלות|שכר דירה|שכר ה?דירה|שכירות|שכ"ד|שכר|תשלום|מקדמה|פי?קדון)(?: (?:ה?כולל(?:ת)?|ה?סופי(?:ת)?|ה?כללי|ה?כלל|ה?כו?ל))?|ש?(?:משלם|משלמת|משלמים|עולה|יעלה|תעלה)')],
  ['percent',word('percentage|percent|per cent|[בלמ]?ה?אחוז(?:ים)?')],
  ['date',word('(?:due |new |expir(?:y|ation) |end |closing |final )?dates?|expir(?:y|ation)|deadline|due day|[ושב]?[בלמכ]?ה?(?:תאריך|מועד|דדליין)(?:(?: של)? ה?(?:אחרון|יעד|סיום|סוף|תפוגה|תוקף))?|ה?תפוגה')],
  ['time',word('times?|hour|[ושב]?[בלמכ]?ה?(?:שעה|שעת)')],
  ['day',word('weekday|day|[ושב]?[בלמכ]?ה?יום')],
  ['name',word('(?:(?:first|last|full|family|whole) )?names?|surname|person|[ושב]?[בלמכ]?ה?שם(?: ה?(?:מלא|פרטי|משפחה))?')],
]
// The rent is not the deposit.
const amounts:[string,RegExp][]=[
  ['deposit',/(?<!\p{L})(?:deposit|down payment|advance)(?!\p{L})|(?<!\p{L})[ובלמהש]{0,3}(?:פי?קדון|מקדמה)(?!\p{L})/iu],['rent',/(?<!\p{L})(?:rent|rental)(?!\p{L})|שכר ה?דירה|שכירות|שכ["״]ד|(?<!\p{L})ה?שכר(?! ה?לימוד)(?!\p{L})/iu],
  ['salary',/(?<!\p{L})(?:salary|wages?|pay ?check)(?!\p{L})|משכורת|(?<!\p{L})ה?שכר(?! ה?(?:דירה|לימוד))(?!\p{L})/iu],['fee',/(?<!\p{L})(?:fees?|dues|admission|entrance)(?!\p{L})|(?<!\p{L})[ובלמהש]{0,3}דמי(?!\p{L})/iu],
  ['budget',/(?<!\p{L})budget(?!\p{L})|תקציב/iu],['discount',/(?<!\p{L})(?:discount|refund)(?!\p{L})|הנחה|החזר/iu],['tax',/(?<!\p{L})(?:tax|vat)(?!\p{L})|מע["״]מ|(?<!\p{L})מס(?!\p{L})/iu],
]
const starts=word('start(?:s|ing)?|begin(?:s|ning)?|[ושה]?(?:מתחיל(?:ה|ים|ות)?|[תי]תחיל(?:ו)?|התחלה|תחילת)|[בל]?ההתחלה')
/** What an amount in this text is for. */
export const amountFor=(text:string)=>amounts.filter(([,pattern])=>pattern.test(text)).map(([name])=>name)
const total=/(?<!\p{L})(?:totals?|costs|עולה|יעלה|תעלה)(?!\p{L})|סך|סה"כ|(?:מחיר|סכום|עלות) ה?(?:כולל|סופי|כללי)/u
const validity='valid|in effect|effective|בתוקף|תקפה?|תקף|תקפים|תקפות'
const deadline=/(?<!\p{L})(?:deadline|expir(?:y|ation|es)|(?:end|closing|final) date|due|by|until|till|before|no later than)(?!\p{L})|דדליין|(?:מועד|תאריך) (?:ה?אחרון|היעד|(?:של )?ה?(?:סיום|סוף))|(?<!\p{L})(?:(?:עד|לפני)(?!\p{L})|לא יאוחר מ)/u
const small=new Set(('it its it\'s this that that\'s the a an to into for with by as in on at of from there here one ones new right correct actual actually real current latest updated old previous former wrong outdated now instead please pls plz hey hi hello just only also so ok okay sorry oops wait '+
  'is are was \'s s be kindly lol haha btw typo mistake error so part section entry item טעות שגיאה עדיף כדאי שינוי עומד עומדת בואו בואי '+
  'את של על אל עם עבור בשביל שזה שזו שזאת שהוא שהיא ל ב מ כ ה ש ל- ב- מ- כ- ה- מה- לה- בה- שב- של- וב- זה זאת זו הוא היא הם כאן פה שם לשם חדש חדשה החדש החדשה נכון נכונה הנכון הנכונה מעודכן מעודכנת מעודכנים ישן ישנה הישן הישנה קודם הקודם הקודמת שגוי שגויה השגוי השגויה במקום עכשיו כעת כרגע מעכשיו בבקשה אופס סליחה רק פשוט היה הייתה היתה יהיה תהיה בעצם אנא נא היי הי אז תנסה תנסי עד לפני').split(' '))
const never=/(?<!\p{L})(?:not|no|never|don't|if|unless|maybe|except|without|and|or|but|than|ו?לא|אל|אם|אולי|בלי|חוץ|או|אבל|אלא|ו?גם)(?!\p{L})/u
const herName=/(?<!\p{L})(?:her|his|their|she|he|called|named|girl|boy|child|kid|daughter|son|baby|subject|שלה|שלו|שמה|שמו|ששמה|ששמו|קוראים|לה|לו|ה?ילדה?|ה?בת|ה?בן|ה?תינוקת?)(?!\p{L})/gu
const kinWord=/(?<!\p{L})(?:girl|boy|child|kid|daughter|son|baby)(?!\p{L})|(?<!\p{L})[ובלמהש]{0,2}(?:ילדה?|תינוקת?|בתי|בני|הבת|הבן)(?!\p{L})/u
/** Does this text speak about a child? */
export const ofChild=(text:string)=>kinWord.test(fold(text))
// "Mr. Green is wrong." does not say what is right.
const wrongAfter=/^[^\p{L}]*(?:is|was|are|isn't|זה|הוא|היא)? ?(?:the |a |an )?(?:wrong|incorrect|outdated|old|mistake|a mistake|typo|error|שגויה?|טעות|ישן|ישנה)(?!\p{L})/u
const mineWords=/(?<!\p{L})(?:my|mine|שלי|ושלי|שמי|ששמי)(?!\p{L})/gu,ourWords=/(?<!\p{L})(?:our|שלנו)(?!\p{L})/gu
const lengths=/^(?:pages?|paragraphs?|sentences?|lines?|words?|columns?|rows?|bullets?|items?|points?|sections?|chapters?|versions?|copies|copy|languages?|questions?|exercises?|examples?|tips?|steps?|reasons?|slides?|options?|ideas?|עמודים|עמוד|דפים|דף|פסקאות|פסקה|משפטים|משפט|שורות|שורה|מילים|מילה|עותקים|גרסאות|שאלות|תרגילים|דוגמאות|טיפים|שלבים|סיבות|שקפים|רעיונות)$/u

/** A verb that asks for a change of what is there. "Make a poster for May 9" does not. */
const changes=/(?<!\p{L})(?:change|update|fix|set(?= (?:the|this|that|my|his|her|our)(?!\p{L}))|correct(?= (?:the|this|that|it|my|his|her|our)(?!\p{L}))|edit|modify|amend|adjust|replace|swap|switch|move|postpone|reschedule|shift)(?!\p{L})|(?<!\p{L})[ולב]?(?:תשנ[היו]|לשנות|תעדכ(?:ן|נ[יו])|עדכ(?:ן|נ[יו])|לעדכן|תחליפ[יו]|תחליף|החל(?:ף|יפ[יו])|להחליף|תתק(?:ן|נ[יו])|תק(?:ן|נ[יו])|לתקן|תזיז[יו]?|להזיז|תדחה|תדח[יו]|לדחות)(?!\p{L})/u
const contactInfo=word('contact(?: (?:info(?:rmation)?|details?|address))?|[בלמכ]?ה?(?:פרטי ה?(?:קשר|התקשרות)|יצירת קשר)')

export function newValue(text:string):NewValue|undefined{
  if(text.length>160||/["?]/u.test(text))return
  const found=valuesIn(text).filter(value=>value.type!=='link')
  // "0507654321" without a dash is a phone number, "4200" may be a price.
  const values=found.map((value):Value=>value.type==='number'&&/^0\d{8,9}$|^\d{10,12}$/u.test(value.text)?{...value,type:'phone'}:value)
  if(values.length>1)return
  const day=values.length?undefined:(() => {
    const last=text.slice(text.lastIndexOf(' ')+1),said=hebrewDay(last)
    return said&&(/(?<![א-ת])ל?יום(?![א-ת])/u.test(text)||/(?<![א-ת])ב?היום(?![א-ת])/u.test(text)&&(firstAct.test(text)||changes.test(text)))?{type:'day' as const,start:text.lastIndexOf(' ')+1,end:text.length,...said} as Value:undefined
  })()
  const value=values[0]??day
  if(value?.type==='number'&&(!/^\d/u.test(value.text)||lengths.test(value.unit??''))||value?.type==='month')return
  // "The name of the file" is no person.
  if(!value&&/(?<!\p{L})names? of (?:the|this|my|our) (?:file|document|folder|project|company|business|school|shop|street|product)|(?<!\p{L})(?:file|document|folder|project|company|business|school|shop|product) ?names?(?!\p{L})|(?<!\p{L})שם ה(?:קובץ|מסמך|תיקייה|פרויקט|חברה|עסק|חנות|מוצר)/iu.test(text))return
  // "2700 ש" is short for shekels.
  const shekels=value?.type==='number'&&/^\d/u.test(value.text)&&/^ ?ש(?![א-ת"״])/u.test(text.slice(value.end))
  let rest=fold(value?text.slice(0,value.start)+' '+text.slice(value.end):text)
  const take=(pattern:RegExp)=>{let hit=false;rest=rest.replace(pattern,part=>{hit=true;return ' '.repeat(part.length)});return hit}
  if(never.test(rest.replace(/lo?nger than|no later than/gu,'')))return
  const verb=fixes.test(rest)?'fix' as const:adds.test(rest)?'add' as const:undefined,about=amountFor(rest),change=firstAct.test(rest)||changes.test(rest)
  const all=take(everywhere),asksIt=take(word('(?:can|could|would|will) you(?: please| maybe)?|(?:i|we)(?: would|\'d) like(?: you)? to|you (?:can|should|may)|(?:אפשר|ניתן|תוכל|תוכלי)(?: בבקשה)?'))
  const bottom=take(bottomWords)
  take(inDocument)
  const blank=take(brackets)
  const kinds=new Set<Kind>(),until=!!value&&['date','time','day'].includes(value.type)&&deadline.test(rest),whole=total.test(rest)
  const first=rest.match(firstAct)?.[0]
  let command=!!first||asksIt
  if(first)rest=' '.repeat(first.length)+rest.slice(first.length)
  if(take(acts))command=true
  if(bottom&&take(adding))command=true
  // "Keep the price at $1,000" next to $1,000 changes nothing.
  const keep=!!value&&take(word('(?:keep|leave|stick)(?: (?:it|this|that|with))?|(?:ת|ל)?(?:שאיר[יו]?|השאר|השאיר[יו]?)'))
  let noun=''
  if(value?.type==='email'&&take(contactInfo))kinds.add('email')
  const start=!!value&&(value.type==='time'||value.type==='date')&&take(starts),valid=until&&(/expir|תפוגה/u.test(rest)||take(word(validity)))
  // "The offer is valid until August 15" says the same as "the last day is August 15".
  if(valid&&value?.type==='date')kinds.add('date')
  for(const [kind,pattern] of nouns){
    const word=rest.match(pattern)?.[0]
    if(take(pattern)){kinds.add(kind);if(kind==='money')noun=word!}
  }
  // "My old number was 555-0170" says what is no longer right, "the rent was 4,200" may do so.
  const past=!command&&/(?<!\p{L})(?:was|were|used to|היה|הייתה|היתה|היו)(?!\p{L})/u.test(rest)
  if(!command&&/(?<!\p{L})(?:old|previous|former|earlier|ה?(?:ישן|ישנה|קודם|קודמת)|לשעבר)(?!\p{L})/u.test(rest))return
  const mine=take(mineWords),ours=take(ourWords),girl=take(herName)
  // The quotation mark in 'Amir Haddad' is no part of the name.
  const wordsLeft=()=>[...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'"-]*/gu)].map(m=>({text:m[0].replace(/(?<=[a-z])'$/u,''),start:m.index})).filter(item=>!small.has(item.text))
  const left:{text:string,start:number}[]=wordsLeft()
  const common=(named:boolean)=>({...(kinds.size?{named:true as const}:{}),sure:command||named&&kinds.size>0&&!past,mine:mine||ours,topic:[] as string[],...(all?{all:true as const}:{}),...(verb?{verb}:{}),...(command?{}:{told:true as const}),...(change?{change:true as const}:{}),...(girl?{her:true as const}:{}),...(ofChild(text)?{kin:true as const}:{})})
  if(value){
    // "Lower it by $50" and "10% more" are no new values.
    if(/(?<!\p{L})by(?!\p{L})/u.test(rest)&&!['date','time','day'].includes(value.type))return
    let what:Kind=value.type as Kind
    if(what==='number')what=kinds.has('money')||shekels?'money':kinds.has('phone')&&/^\d{7,12}$/u.test(value.text)?'phone':'number'
    // "the viewing day", and not "ליום חמישי"
    const day=change&&what==='day'&&/(?<!\p{L})(?:weekday|day|[ושב]?[בלמכ]?ה?יום)(?!\p{L})/u.test(fold(text.slice(0,value.start).replace(/(?<![א-ת])[בלמ]?ה?יום\s+$/u,'')))
    kinds.delete('day');if(what==='day')kinds.delete('date')
    // "Change that number to $150", "שימי שם 6 במרץ"
    if(/(?<!\p{L})(?:numbers?|מספר)(?!\p{L})/u.test(fold(text))&&!/phone|mobile|cell|contact|whatsapp|טלפון|נייד|קשר/u.test(fold(text)))kinds.delete('phone')
    if(/(?<!\p{L})שם(?!\p{L})/u.test(text)&&!/(?<!\p{L})(?:[ושבלמ]?השם|שם ה?(?:מלא|פרטי|משפחה)|names?)(?!\p{L})/u.test(fold(text)))kinds.delete('name')
    if([...kinds].some(kind=>kind!==what&&!(what==='number'&&kind==='phone')))return
    // "The address" of an e-mail, "4,200 a month"
    const topic=left.map(item=>item.text).filter(word=>!(until&&/^(?:until|till|by|before|due)$/u.test(word))&&!(what==='email'&&/^[לב]?ה?כתובת$|^address$/u.test(word))&&!(what==='money'&&/^(?:per|each|every|monthly|weekly|months?|weeks?|years?|[בל]?ה?(?:חודש|שבוע|שנה)|כל)$/u.test(word)))
    // "Make it 18" does not say what has eighteen, and "make it 4200" can only be about money.
    const guess=what==='number'&&!topic.length&&!value.unit
    if(guess&&(Number(value.key)<100||!Number.isInteger(Number(value.key))&&!/[.,]\d{2}$/u.test(value.text)))return
    if(guess)what='money'
    if(bottom||!command&&wrongAfter.test(fold(text.slice(value.end))))return
    return {...common(kinds.size>0||until||start),...(keep||girl?{sure:false}:{}),...(day?{named:true as const}:{}),...(guess?{sure:false,...(command||kinds.size?{said:true as const}:{})}:{}),...(valid?{valid:true as const}:{}),...(what==='number'&&value.unit?{unit:value.unit}:{}),what,now:what==='day'&&hebrewText(value.text)?'יום '+value.text:value.text,topic,
      ...(blank?{place:'blank' as const}:whole&&what==='money'?{place:'total' as const}:until?{place:'deadline' as const}:start?{place:'start' as const}:{}),...(about.length&&what==='money'?{about}:{}),...(noun?{noun}:{})}
  }
  // A name: one run of words that are nothing else.
  let extra=false
  if(/^\s*(?:please )?(?:add|include|append|sign)(?!\p{L})|^\s*(?:תוסיפ?[יו]?ף?|הוסיפ?[יו]?ף?|להוסיף|תצרפ?[יו]?ף?)(?!\p{L})/u.test(rest)&&take(adding)){command=true;extra=true;left.splice(0,left.length,...wordsLeft())}
  if(!left.length||left.length>4||kinds.size&&!kinds.has('name')||kinds.size>1||ours)return
  const from=left[0].start,end=left.at(-1)!.start+left.at(-1)!.text.length,run=text.slice(from,end).trim(),hebrew=hebrewText(run)
  if(run.split(/\s+/u).length!==left.length||!command&&wrongAfter.test(fold(text.slice(end))))return
  // "An Cohen" and "Noa An" are longer than the words that are left.
  if(!hebrew&&/(?:^|\s)\p{Ll}/u.test(text)&&(/(?<=\s)\p{Lu}\p{L}*\s+$/u.test(text.slice(0,from))||/^\s+\p{Lu}/u.test(text.slice(end)))||!hebrew&&/'(?:m|t|re|ve|ll|d)$/iu.test(run))return
  // "Change Dana to An" and "דנה צריך להיות שלי": what stands behind is the new name.
  if(change&&/^\s+(?:to|with|by|into)\s+\S/iu.test(text.slice(end))||/^\s+(?:(?:צריך|צריכה|אמורה?) להיות|(?:should|must|has to|needs to|ought to) (?:be|say|read))(?!\p{L})/iu.test(text.slice(end)))return
  let words=newName(run.split(/\s+/u).map(item=>item.replace(/^-/u,'')),'ל')
  // "An instead of Dana" names the old one last.
  if(/(?<!\p{L})(?:instead of|rather than|in place of|not|במקום|ו?לא)\s+(?:ל-?)?$/iu.test(text.slice(0,from)))return
  if(words.some(item=>/^(?:instead|rather|not|than|במקום|ולא|אלא)$/iu.test(item)))return
  // "מנועה" can be from Noa, and it is no name that anybody knows.
  if(hebrew&&!firstName(words[0])&&!isTitle(words[0])&&isPerson(words)&&/^[ובמכש]/u.test(words[0]))return
  // "כהנ" is a slip for "כהן".
  words=words.map(item=>/[א-ת]{2}[כמנצ]$/u.test(item)?item.replace(/.$/u,letter=>({'כ':'ך','מ':'ם','נ':'ן','צ':'ץ'})[letter]!):item)
  // "דנה לוי ונועה כהן" and "דנה לוי לנועה כהן" are two people.
  if(words.slice(1).some(item=>/^[ולב]/u.test(item)&&!firstName(item)&&!!firstName(item.slice(1)))||words.some(item=>/^(?:and|&)$/iu.test(item)))return
  // "update the name to ms dunn"
  const titled=isTitle(words[0])&&words.length>1
  // "שם המשפחה שלי הוא קליין"
  const surname=hebrew&&words.length===1&&/(?<!\p{L})שם ה?משפחה/u.test(text)&&(!!familyName(words[0])||words[0].length>2&&!ordinaryWord(words[0])&&!/^ה/u.test(words[0])&&'maybe')
  const known=isPerson(words)||!!surname||!hebrew&&kinds.has('name')&&capitals(words)&&words.length<4&&!words.some(item=>light.has(fold(item)))
  // "Daniel is mine" can be about a son, a dog or a coat. It is no signature.
  if(mine&&!command&&!kinds.has('name')&&!bottom&&!girl&&!blank)return
  if(!known||!onlyName(words)||!hebrew&&!capitals(words)&&!(titled&&(command||kinds.has('name')))&&firstName(words[isTitle(words[0])?1:0]??'')!=='name')return
  // "noa levi" gets its capital letters, and "Will de Silva" keeps its small one.
  const kept=!hebrew&&words.some(item=>/^\p{Lu}/u.test(item))?/^(?:de|da|di|del|della|van|von|der|den|la|le|el|al|bin|ben|ibn|abu|dos|du|ter|ten)$/u:/^$/u
  if(!hebrew)words=words.map(item=>kept.test(item)?item:item.replace(/^\p{Ll}/u,letter=>letter.toUpperCase()))
  const said=fold(text),part=words.length>1?undefined:/(?<!\p{L})(?:first|given) name|forename|שם ה?פרטי/u.test(said)?'first' as const:/(?<!\p{L})(?:last name|surname|family name)|שם ה?משפחה/u.test(said)?'last' as const:undefined
  // "The name of Noa Cohen" is no whole sentence.
  const fragment=!command&&/(?<!\p{L})(?:of|for|with|on|at|about|של|על|עם|אצל|ליד|לפני|אחרי|בלי)\s+$/iu.test(text.slice(0,from))
  return {...common(kinds.has('name')||girl||bottom||mine||blank),...(fragment||surname==='maybe'&&!isPerson(words)?{sure:false}:{}),what:'name',now:words.join(' '),...(part?{part}:{}),...(extra?{extra:true as const,verb:'add' as const}:{}),...((mine||bottom)&&!girl?{place:'signature' as const}:blank?{place:'blank' as const}:{})}
}
const flawed=/(?<!\p{L})(?:(?:יש|נפלה|נפל) (?:לך |לכם )?(?:טעות|שגיאה|בלבול) ב(?=\p{L})|טעית[םן]? ב(?=\p{L}))|(?<!\p{L})(?:there(?:'s| is) (?:a |an |some )?(?:mistake|error|typo|problem) (?:in|with)|(?:(?:is|are|was|has|have|got|had) )?(?:been )?(?:spelled |spelt |written )?(?:wrong(?:ly)?|incorrect(?:ly)?|outdated|misspelled|mistaken|changed|(?:not|isn't) (?:right|correct|up to date|valid|true)(?: anymore| any more)?|no longer (?:right|correct|valid|true))|a (?:mistake|typo)|(?:זה )?טעות|(?:כבר )?לא (?:נכו(?:ן|נה)|מדויקת?|מעודכ(?:ן|נת)|תקפה?|רלוונטית?)|שגויה?|השתנ(?:ה|תה)|התחלפה?)(?!\p{L}| to(?!\p{L})| ל-?)/u
const placeWords=word('(?:(?:new|right|correct|street) )?(?:address|location|place|venue|spot)|where|[ושב]?[בלמכ]?ה?(?:כתובת|מיקום|מקום)|איפה')
/** "Change it to 12 Garden Street", "new place is 12 Garden Street", "רחוב הגן 12" */
export function addressValue(text:string):{now:string,sure:boolean,mine:boolean}|undefined{
  // "Write to 22 Oak Street" is about a letter to somebody and not about the address in this one.
  if(text.length>160||/["?]/u.test(text)||/^(?:please )?write to /iu.test(text))return
  const found=[...fold(text).matchAll(addressPattern)]
  if(found.length!==1)return
  const [match]=found,street=text.slice(0,match.index).match(/(?:רחוב|רח')\s+$/u)?.[0].length??0,start=match.index-street,end=match.index+match[0].length
  let rest=fold(text.slice(0,start)+' '+text.slice(end))
  if(never.test(rest))return
  const take=(pattern:RegExp)=>{let hit=false;rest=rest.replace(pattern,part=>{hit=true;return ' '.repeat(part.length)});return hit}
  const first=rest.match(firstAct)?.[0];if(first)rest=rest.slice(first.length)
  take(inDocument)
  const command=take(acts)||!!first,named=take(placeWords),mine=take(mineWords)||take(ourWords)
  return [...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'"-]*/gu)].every(m=>small.has(m[0]))?{now:text.slice(start,end),sure:command||named,mine}:undefined
}
/** "Change it to Cedar Street", "it was actually on cedar street", "תשני לרחוב הזית": a street without a number */
export function streetValue(text:string):{now:string,sure:boolean,hidden?:true}|undefined{
  if(text.length>120||/["?\d]/u.test(text))return
  // "Change the street to Cedar", "נשנה את שם הרחוב לזית"
  const only=fold(text).match(/^(?:change|update|fix|correct|set|rename) the (?:street(?: name)?|name of the street) (?:to|into) (?:the )?(\p{L}[\p{L}'-]+(?: \p{L}[\p{L}'-]+)?)$/u)??fold(text).match(/^(?:בוא[יו]? )?(?:תשנ[היו]|שנ[היו]|שינ[היו]|נשנה|לשנות|תתקנ?[יו]?|תתקן|לתקן|תעדכנ?[יו]?|תעדכן|לעדכן) את (?:ה?שם (?:של )?)?הרחוב ל([א-ת][א-ת"'-]+(?: [א-ת"'-]+)?)$/u)
  if(only&&!new RegExp(' '+roads+'$','u').test(only[1])&&!never.test(only[1])&&!only[1].split(' ').some(item=>small.has(item)||light.has(item)))return {now:text.slice(text.length-only[1].length),sure:true,...(hebrewText(only[1])&&!/^(?:רחוב|רח'|שדרות|שד'|סמטת) /u.test(only[1])?{hidden:true as const}:{})}
  // "change the street name to cedar street": the last one is the new one, without "name to".
  let start=0,now=''
  for(const match of fold(text).matchAll(new RegExp(streetNamed.source,'giu'))){
    let at=match.index,name=match[0]
    // "Write a new letter to Oak Street": the name begins behind the last small word, and behind a word without a capital letter when "Street" has one.
    const typed=text.slice(at,at+name.length).split(' '),plainWord=(item:string,i:number)=>i<typed.length-1&&(/^(?:to|in|on|at|for|from|of|near|by|and|or|into|is|was|be)$/iu.test(item)||/^\p{Lu}/u.test(typed.at(-1)!)&&/^\p{Ll}/u.test(item)&&!/^(?:de|la|le|van|von)$/u.test(item)),last=hebrewText(name)?-1:typed.map(plainWord).lastIndexOf(true)
    if(last>=0){const cut=typed.slice(0,last+1).join(' ').length+1;at+=cut;name=name.slice(cut)}
    while(!hebrewText(name)&&/ /u.test(name)&&(small.has(name.split(' ')[0])||light.has(name.split(' ')[0])||/^(?:change|make|put|use|update|say|says|write|name|street|address|place|location)$/u.test(name.split(' ')[0]))){const cut=name.indexOf(' ')+1;at+=cut;name=name.slice(cut)}
    if(/ /u.test(name)){start=at;now=name}
  }
  if(!now)return
  const words=now.split(' ')
  // "לרחוב הזית בבקשה"
  while(hebrewText(now)&&words.length>2&&(small.has(words.at(-1)!)||light.has(words.at(-1)!)))words.pop()
  if(words.length<2)return
  const end=start+words.join(' ').length
  let rest=text===''?'':fold(text.slice(0,start)+' '+text.slice(end))
  if(never.test(rest))return
  const take=(pattern:RegExp)=>{let hit=false;rest=rest.replace(pattern,part=>{hit=true;return ' '.repeat(part.length)});return hit}
  const said=/(?<!\p{L})(?:actually|instead|now|בעצם|דווקא|עכשיו)(?!\p{L})/u.test(rest),first=rest.match(firstAct)?.[0];if(first)rest=rest.slice(first.length)
  take(inDocument)
  const command=take(acts)||!!first,named=take(placeWords)||take(word('street(?: name)?|name of the street|(?:[ושב]?[בלמכ]?ה?שם )?[ושב]?[בלמכ]?ה?רחוב'))
  return [...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'"-]*/gu)].every(m=>small.has(m[0]))?{now:text.slice(start,end),sure:command||named||said}:undefined
}
/** What is asked for without its new value. `was` is the old one, when the message names it. */
export type Missing={what:Kind|'address',says?:true,was?:string}
/** "Change the phone number", "the date is wrong" and "my old number was 555-0170" do not say what is right. Nobody but the person knows it. */
export function unnamedValue(text:string):Missing|undefined{
  if(text.length>90||/["?[]/u.test(text))return
  const values=valuesIn(text).filter(value=>value.type!=='number'||/\d/u.test(value.text)),[old]=values
  if(values.length>1)return
  let rest=fold(old?text.slice(0,old.start)+' '+text.slice(old.end):text)
  const says=flawed.test(rest)||!!old&&/(?<!\p{L})(?:old|previous|former|ה?(?:ישן|ישנה|קודם|קודמת))(?!\p{L})/u.test(rest)&&/(?<!\p{L})(?:is|was|היה|הייתה|היתה|הוא|היא)(?!\p{L})/u.test(rest)
  if(old&&!says||/\d/u.test(rest))return
  rest=rest.replace(flawed,' ')
  if(never.test(rest))return
  const take=(pattern:RegExp)=>{let hit=false;rest=rest.replace(pattern,part=>{hit=true;return ' '.repeat(part.length)});return hit}
  const change=says?/^/u.exec(rest)?.[0]:/^\s*(?:(?:can|could|would|will) you |i(?:'d| would) like(?: you)? to |i (?:want|need)(?: you)? to |(?:אפשר|ניתן|תוכל|תוכלי|אני רוצה|אני צריכה?|צריך) )?(?:(?:please|just|also|בבקשה) )*(?:change|update|replace|correct|switch|swap|edit|(?:תשנ[היו]|שנ[היו]|שינ[היו]|לשנות|תעדכן|תעדכנ[יו]|עדכן|עדכנ[יו]|לעדכן|תחליף|תחליפ[יו]|החלף|החליפ[יו]|להחליף|תתקנ?[יו]?|תתקן|תקן|לתקן))(?!\p{L})/u.exec(rest)?.[0]
  if(change===undefined)return
  rest=rest.slice(change.length)
  take(inDocument)
  // "The numbers" and "the amounts" are more than one.
  const found:Missing['what'][]=nouns.filter(([,pattern])=>take(pattern)).map(([kind])=>kind).filter(kind=>kind!=='day')
  if(take(word('(?:(?:home|street|postal) )?address|[ושב]?[בלמכ]?ה?כתובת')))found.push('address')
  take(mineWords);take(ourWords);take(herName)
  const known=[...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'"-]*/gu)].every(m=>small.has(m[0]))
  // "555-0170 is wrong" says itself what it is.
  if(old&&!found.length&&old.type!=='link'&&old.type!=='month')found.push(old.type==='number'&&/^0\d{8,9}$/u.test(old.text)?'phone':old.type)
  return known&&found.length===1&&!/(?<!\p{L})(?:numbers|names|dates|times|prices|amounts|totals|costs|מספרים|שמות|תאריכים|מחירים|סכומים)(?!\p{L})/u.test(fold(text))?{what:found[0],...(says?{says:true as const}:{}),...(old?{was:old.text}:{})}:undefined
}
/** Do these words only say "put this here": "שימי שם של", "please use the name"? */
export function onlySmallWords(text:string){
  let rest=fold(text)
  for(const pattern of [acts,...nouns.map(([,pattern])=>pattern),herName])rest=rest.replace(pattern,' ')
  return [...rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'"-]*/gu)].every(m=>small.has(m[0]))
}
