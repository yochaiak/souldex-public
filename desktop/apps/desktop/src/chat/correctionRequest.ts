import {dayOnly,hebrewDay,onlyValue,valuesIn,type Value,type ValueType} from './factValues'
import {familyName,firstName,ordinaryWord} from './firstNames'
import {addressValue,newValue,onlySmallWords,streetValue,unnamedValue,type Missing,type NewValue} from './newValue'
import {beforeTitle,capitals,distance,fold,groupNoun,groupWord,hebrewPlace,hebrewText,isPerson,fullName,isTitle,knownFirst,light,newName,personOf,nameOf,onlyName,placeWord,withoutPrefix,wordsIn,type Person} from './personName'
import {opening} from './sentenceStart'
import {statement} from './statement'
import {standIn} from './wordName'

// Reads a message that corrects a name or a fact: "It is for Noa Cohen, not Dana
// Levi.", "Change 15:00 to 14:30", "המספר החדש שלי הוא 050-7654321". Every sentence
// has to be such a correction. Otherwise the whole message goes to the model.

export type Fact='phone'|'email'|'address'|'name'|'date'|'time'|'day'|'month'|'money'|'percent'|'number'
export type Side='reader'|'signer'
export type Wish=(
  /** `sure` is false when the words may not be about the document: "I gave it to Noa, not Dana". */
  {kind:'values',pairs:{was:Value,now:Value}[],lead:string,command:boolean,
    /** "after seven" is a time. `rest` are words behind the value: "$1,250 rent". */
    clock?:boolean,rest?:string,
    /** These places are meant, others with the same value stay. */
    only?:{part:0|1,start:number}[],
    /** "Herzl" in "Herzl 12, not 21", and `at` for "ב-12", which can be a time. */
    label?:string,at?:true}|
  {kind:'person',was:Person,now:Person,old:string,sure:boolean,lead?:string,
    /** Two words with capital letters that are no known names. They can be a company too. */
    loose?:boolean,
    /** "Daniel joins, not Michael": the new name had other words behind it. */
    cut?:true,
    /** "Change Samuel's name to Ortega" can mean his family name. */
    called?:true,
    /** "Samia's last name is Nasser": Nasser is a first name as well. */
    last?:true,
    /** "It is for Noa" is about the reader of the letter, "my name is Noa" about the one who signs. */
    side?:Side}|
  {kind:'phrase',was:string,now:string,sure:boolean,lead:string,quoted:boolean,
    /** "הדוד לוין, לא הדוד ברג" is about one name, in all places. */
    named?:true,
    /** Both texts stand in quotation marks and count to the letter. */
    letter?:true,
    /** An ordinary word, which may only change where it stands once. */
    once?:boolean,
    /** "in Boston": the same town can stand in the text for something else as well. */
    place?:true,
    side?:Side,
    /** It says "the party is on March 3", it should be March 5. Only the date changes. */
    inside?:{was:Value,now:Value}}|
  {kind:'fact',what:Fact,now:string,mine:boolean,topic:string,
    /** "12 Garden Street" alone does not say what should happen. */
    unsure?:true,
    /** "Cedar Street" without a number */
    street?:true,
    /** The new street stood behind "ל", which can hide the article: "לזית" is הזית or זית. */
    hidden?:true,
    /** The same message with every word that has to stand in the document, for "the viewing day" when no line says so. */
    other?:NewValue}|
  {kind:'new'}&NewValue|
  {kind:'blank',inside:string,now:string}|
  {kind:'open',mine?:true}&Missing|
  {kind:'sign',name:string,
    /** "This is Noa Cohen." */
    unsure?:true,
    /** "My last name is Klein" says only one half. */
    part?:'first'|'last'})&{all?:boolean,title?:boolean,he:boolean}
/** Does this phrase stand in the document, and does it look like a name there? */
/** `alone`: without a short Hebrew word that is written together with it */
/** `names` are the people whose name is an ordinary word as well. */
export type Known=((phrase:string,alone?:true)=>'person'|'name'|'street'|'words'|undefined)&{names?:()=>string[]}

/** One kind of quotation mark, dash and space. Without Hebrew vowel points and direction marks. */
export const plain=(text:string)=>text.normalize('NFC').replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,'')
  .replace(/[’‘´`׳]/gu,"'").replace(/''|[“”„״]/gu,'"').replace(/(?<=[א-ת])(?<!(?<![א-ת])[בלמהוכש](?="[בלמהוכש]-\d))"(?=[א-ת](?![א-ת]))/gu,'״').replace(/[‐‑‒–—−־]/gu,'-').replace(/[^\S\n]+/gu,' ').trim()

// “Noa Cohen instead of Dana Levi”: copied from an answer with its quotation marks
export const unquoted=(text:string)=>text.replace(/^\s*(?:(?:write|כתבו)(?: for example| למשל)?: ?)?(?:["“”„″״]((?:[^"“”„″״\n]|(?<=[א-ת])["״](?=[א-ת](?![א-ת])))+)["“”„″״]|['‘’]([^'‘’\n]+)['‘’])[.!]?\s*$/iu,'$1$2')

// "Mr. Brown" and "D. Levi" do not end a sentence.
export function sentences(text:string){
  const parts:string[]=[]
  for(const piece of text.split(/(?<=[.!?…])\s+|\n+/u)){
    const last=parts.at(-1)
    if(last!==undefined&&/(?:^|[\s("'])(?:mr|mrs|ms|dr|prof|st|no|nr|jr|sr|adv|rev|eng|capt|maj|sgt|lt|col|gen|atty|\p{L})\.$/iu.test(last))parts[parts.length-1]=last+' '+piece
    else if(piece.trim())parts.push(piece.trim())
  }
  return parts
}

const documents='(?:letter|document|text|notice|invitation|invite|file|invoice|e-?mail|draft|page|flyer|poster|sign|report|offer|note|message|card|announcement|agreement|contract|form|list|pdf|word file|recommendation)'
const hebrewDocuments='(?:מכתב|מסמך|טקסט|הודעה|הזמנה|קובץ|חשבונית|דף|מייל|טיוטה|דוח|הצעה|פתק|ברכה|מודעה|שלט|חוזה|טופס|רשימה|המלצה)'
const thing='(?:names?|dates?|days?|times?|(?:phone )?numbers?|phone|e-?mail(?: address)?|address|places?|prices?|amounts?|spelling|word|mistake|error|typo)',hebrewThing='(?:שם|תאריך|יום|שעה|מספר|טלפון|מייל|כתובת|מקום|מחיר|סכום|מילה|איות|טעות)'
const opener=new RegExp('^(?:(?:hey|hi|hello|היי|הי|שלום)(?: there)? (?=(?:can|could|would|will|please|change|fix|update|you|i|it|the|my|אפשר|תוכלי?|תשנ[היו]|תתקנ?[יו]?|יש|זה|השם)(?!\\p{L}))|(?:oh no|no|nope|hey|hi|hello|well|hmm+|ah|update|correction|small correction|wrong|(?:my|a small|small|a) (?:mistake|bad|fault|typo|error)|i made a (?:small )?mistake|one (?:more )?(?:small )?(?:thing|correction|mistake|fix)|'+
  '(?:there(?:\'s| is)|i (?:see|found|noticed)|you have|you made) (?:a|one|another) (?:small )?(?:mistake|error|typo)(?: in (?:it|there|the \\p{L}+))?|(?:that|this|it)(?:\'s| is| was) (?:wrong|not right|not correct|incorrect|a mistake|an error|my mistake|a typo)|'+
  '(?:very )?(?:nice|good|great|perfect|lovely)(?: letter| text| work| job)?(?: but| only)?|thanks|thank you|by the way|btw|(?:דרך )?אגב|'+
  'לא|היי|הי|שלום|תיקון(?: קטן)?|(?:(?:זו|זאת|הייתה|היתה|יש) )?טעות(?: שלי| קטנה)?(?: ב\\p{L}+)?|טעיתי?(?: ב\\p{L}+)?|התבלבלתי?(?: ב\\p{L}+)?|יש (?:פה |כאן |שם |לי |לך )?(?:טעות|שגיאה)(?: קטנה| אחת)?(?: ב\\p{L}+)?|(?:זה|זאת|זו) (?:לא נכון|לא מדויק|טעות|שגוי)|(?:עוד )?(?:משהו|דבר|תיקון)(?: אחד| קטן| נוסף)?|(?:יפה|מצוין|מעולה|נהדר|טוב)(?: מאוד)?|תודה)(?:[,.:;!]+|\\s-+)\\s*|'+
  '(?:sorry|oh|oops|wait|actually|ok(?:ay)?|and|also|but|so|please|just|in fact|you know|no(?= (?:it|it\'s|its|the|i|my|we|she|he|her|his) )|סליחה|אופס|רגע|אה|אוי|בעצם|אוקיי?|אז|גם|אבל|בבקשה|רק|לא(?= (?:זה|זאת|זו|השם|המכתב) ))(?:[,.:;!]+\\s*|\\s-+\\s*|\\s+)|'+
  '(?:(?:please )?(?:correct|fix|change|update|check|note) (?:the|this|that|her|his|my|our) '+thing+'|(?:wrong|incorrect) \\p{L}+(?: \\p{L}+)?|(?:the )?(?:(?:correct|right|new) )?'+thing+'|(?:(?:בבקשה )?(?:תתקן|תתקני|תקן|תקני|לתקן|תשנה|תשני|שנה|לשנות|תעדכן|תעדכני|עדכן|לעדכן|שים לב|שימי לב)(?: בבקשה)? (?:ל|את )?)?ה?'+hebrewThing+'(?: (?:ה?נכון|ה?נכונה|לא נכון|לא נכונה|ה?שגויה?))?)\\s*(?:[:;!]+|,|\\s-+)\\s*(?=\\S)|'+
  'in (?:the|this|my|your) '+documents+',? |ב'+hebrewDocuments+',? |ו(?=(?:שמי|קוראים לי|השם שלי|הטלפון|המספר|המייל|הכתובת|אני)(?![א-ת])))','iu')
const closer=new RegExp('(?:^|[,.;:!]*\\s+(?:-+\\s*)?|[,.;:!]+\\s*)(?:lol|lmao|(?:ha){2,}h?|(?:he){2,}|xd|asap|real quick|right away|right now|if (?:you can|possible)|when you (?:can|get a chance|have a (?:minute|moment|second))|ח{2,}|דחוף|מהר|כשאפשר|אם אפשר|אם תוכלי?|please|pls|plz|thanks(?: a lot)?|thank you(?: very much| so much)?|thx|sorry(?: about that| for that)?|ok(?:ay)?|my mistake|my bad|by the way|btw|'+
  '(?:and )?(?:(?:can|could|would) you )?(?:please )?(?:fix|correct|change|update|repair|adjust) (?:it|that|this|them)(?: please| for me| accordingly)?|'+
  '(?:and )?(?:i|we) (?:need|want|would like) (?:it|this|that) (?:to be )?(?:fixed|changed|corrected|updated|done|right)(?: (?:now|today|soon|quickly|please))?|'+
  '(?:and )?(?:the rest|everything else|all the rest) (?:is|was|can stay|stays) (?:as it is|fine|good|great|perfect|ok(?:ay)?|the same)|(?:and )?(?:leave|keep) (?:the rest|everything else)(?: as it is| the same| unchanged)?|(?:and )?(?:nothing else|only that|just that)|'+
  '(?:and )?(?:don\'t|do not) (?:change|touch) (?:anything|the rest|everything) ?(?:else)?|'+
  '(?<=\\s)(?:and )?(?:not|instead of) (?:the|that) (?:one|(?:other|old|current|wrong|previous|existing) (?:one|number|name|date|time|address|price))(?: (?:that(?:\'s| is) |which is )?(?:written|listed|shown|there|here|in (?:there|it|the \\p{L}+))(?: (?:there|here|now|in (?:it|the \\p{L}+)))?)?|'+
  '(?<=\\s)(?:ו?לא|במקום) (?:(?:זה|זאת|זו|מה) ש(?:כתוב|כתובה|רשום|רשומה|מופיע|מופיעה|יש)(?: (?:שם|כאן|פה|עכשיו|כרגע|במסמך|במכתב))?|ה(?:ישן|ישנה|קודם|קודמת|נוכחי|נוכחית))|'+
  'בבקשה|תודה(?: רבה)?|סליחה|טעות שלי|(?:ו?(?:אפשר|תוכל|תוכלי) )?ו?(?:ל?תקן|תתקן|תתקני|תקני|תקנו|תשנה|תשני|לשנות|שנה|תעדכן|תעדכני|עדכן|לעדכן|תחליף|תחליפי|להחליף)(?: את זה| זאת| בבקשה| לי)*|'+
  'ו?(?:כל )?(?:השאר|היתר) (?:בסדר|טוב|מצוין|מעולה|נשאר|יישאר|אותו דבר)(?: אותו דבר| כמו שהוא)?|ו?(?:אל תשנה|אל תשני|בלי לשנות|לא לשנות) (?:שום דבר|כלום|את השאר|משהו)(?: אחר)?|ו?רק (?:את )?זה|ו?שום דבר אחר|'+
  '(?<=\\s)(?:in|on) (?:the|this|that|my|your) (?:(?:whole|entire|current|new) )?(?:'+documents+'|line|sentence|paragraph|row)|(?<=\\s)ב'+hebrewDocuments+'(?: הזה| הזאת| הזו)?)[.!]*$','iu')
const everywhere=/(?:,? (?:everywhere|in all places|each time|every time|all over|throughout(?: the \p{L}+)?|in the (?:whole|entire) \p{L}+|in both places)| (?:בכל מקום|בכל המקומות|בכל פעם|בכל ה\p{L}+|לאורך כל ה\p{L}+|בשני המקומות))$/iu
const inTitle=/^(?:in the (?:title|heading|headline|subject(?: line)?),? |בכותרת,? )|,? (?:in the (?:title|heading|headline|subject(?: line)?)|בכותרת)$/iu
const polite=/^(?:(?:make sure|be sure|don't forget|do not forget|remember)(?: that)? (?:to |you )?|(?:תוודא|תוודאי|לוודא|תדאג|תדאגי|לדאוג) ש|(?:אל תשכח[יו]?|לא לשכוח) |(?:can|could|would|will) you (?:please |maybe |also )?|you (?:can|may|could|should) (?:please |also |just )?|would you mind |(?:is it|would it be) possible to |i(?:'d| would) like (?:you )?to |i want (?:you )?to |(?:האם )?(?:אפשר|אפשרי|ניתן)(?: בבקשה)? |(?:האם )?(?:תוכל|תוכלי|תוכלו|את יכולה|אתה יכול|אתם יכולים)(?: בבקשה)? |אני רוצה |(?:אנא|נא) |(?:אני |אנחנו )?(?:צריכ?ה?|צריך|צריכים|חייב|חייבת|חייבים|חשוב|רוצה) (?:ש(?=ה)|(?=ל(?:תקן|שנות|עדכן|החליף|כתוב|רשום)(?![א-ת]))))/iu
const asks=/^(?:is|are|was|were|does|do|did|has|have|had|should|shall|may(?= (?:i|we|the|it|this)(?!\p{L}))|might|why|what|when|where|who|whom|whose|which|how|isn't|aren't|wasn't|doesn't|didn't|האם|למה|מדוע|מתי|איפה|היכן|מי|מה|איך|כיצד|כמה|איזה|איזו|אילו)(?![\p{L}'])/iu
// "If it is for Noa", "Don't change Dana to Noa".
const open=/\b(?:if|unless|whether|maybe|perhaps|might|(?:may|could) be|wonder|wish|imagine|suppose|don't|do not|never|no need|shouldn't)\b|(?<![א-ת])(?:אם|אולי|י?יתכן|יכולה? להיות|הלוואי|נניח|אל|לעולם|(?:עשוי|עשויה|עלול|עלולה|עשויים|עלולים) להיות|אין צורך|לא צריך(?! להיות)|לא צריכה(?! להיות)|אסור)(?![א-ת])/iu

export type Bare={text:string,all?:boolean,title?:boolean,asked:boolean}
/** The sentence without "Sorry, my mistake:" and "please fix it". */
export function bare(sentence:string):Bare{
  let text=sentence.trim(),all=false,title=false,asked=/\?\s*$/u.test(text)
  // "Her surname is Ortega, can you fix that?" is a request.
  if(/(?:,|\band)\s+(?:can|could|would|will) you (?:please )?(?:fix|correct|change|update|repair|adjust) (?:it|that|this|them)[\s?]*$|(?:,| ו)\s*(?:אפשר|תוכלי?|תוכל) (?:בבקשה )?(?:לתקן|לשנות|לעדכן|להחליף)(?: את זה| זאת)?[\s?]*$/iu.test(text))asked=false
  text=text.replace(/[\s.!?…]+$/u,'').replace(/ (?:please|בבקשה)(?= )/giu,'').replace(/\s*\(\s*((?:and |but |ו)?(?:not|instead of|rather than|לא|במקום)\s[^()]*)\)/giu,', $1')
  for(let i=0,before='';i<8&&before!==text;i++){
    before=text
    text=text.replace(opener,'').replace(closer,'').trim()
    if(everywhere.test(text)){all=true;text=text.replace(everywhere,'')}
    if(inTitle.test(text)){title=true;text=text.replace(inTitle,'')}
  }
  // "Make sure it says Ms. Dunn instead of Ms. Donovan" names the right one first. "It says Dunn instead of Donovan" names the mistake.
  text=text.replace(/^(?:(?:please|just|also) )*(?:make|be) sure(?: that)? (it|this|that|there|the \p{L}+|(?:my|her|his|our) \p{L}+)(?: now)? (?:says?|reads?|shows?|has|is)(?= )/iu,'$1 should say')
    .replace(/^(?:(?:בבקשה|רק|גם) )*(?:תוודא|תוודאי|לוודא|תדאג|תדאגי|לדאוג|תבדוק|תבדקי) ש(?:(?:ב?זה|ב?מכתב|ה?מכתב|שם|שמה) )?(?:(?:יהיה|יופיע|יגיד) )?(?:(?:כתוב|רשום) )?(?=\S.* (?:במקום|ו?לא) )/u,'צריך להיות כתוב ')
  const request=text.replace(polite,'')
  // "Can you change it?" is a request, "Is it for Noa, not Dana?" a question.
  if(request!==text){text=request;asked=false}
  return {text,...(all?{all}:{}),...(title?{title}:{}),asked}
}

const unquote=(text:string)=>{const inner=text.trim().match(/^"([^"\n]+)"$|^'([^'\n]+)'$/u);return inner?(inner[1]??inner[2]).trim():undefined}
const nouns='(?:(?:new|old|wrong|current|word|words|phrase|term|text|name|names|date|day|time|phone|telephone|mobile|cell|number|e-?mail|address|price|rent|total|amount|sum|title|line) )'
const inFront=new RegExp('^(?:(?:every|each|כל)\\s+|(?:the|a|an|my|her|his|our|their) (?='+nouns+')|'+nouns+'(?=\\S)|(?:is|was|are|were|be|it\'s|its|it is|that\'s|for|to|at|on|in|from|about|with|by|of|as|called|named|spelled|the|now|actually|really)\\s+|'+
  '(?:בשביל|עבור|על|אל|עם|של|את|אצל|לגבי|אודות|זה|זו|זאת|הוא|היא|בטעות|כרגע|עכשיו|כעת|בעצם|המילה|השם|התאריך|השעה|המספר|הטלפון|המייל|הכתובת|הסכום|המחיר|מאת)\\s+|[בלמהוכש]{1,2}-(?=["\\d]))','iu')
/** "for Dana Levi" is Dana Levi. */
const behind=/\s+(?:now|instead|actually|any ?more|any longer|lol|(?:ha){2,}h?|עכשיו|כעת|בעצם|מעכשיו|יותר|ח{2,})$/iu
function core(text:string){
  let rest=text.trim().replace(/^[,;:]+|[,;:]+$/gu,'').trim()
  if(!unquote(rest))rest=rest.replace(behind,'')
  for(let before='';before!==rest;){
    before=rest
    if(unquote(rest))break
    rest=rest.replace(inFront,'').trim()
  }
  return rest
}

// "We start at 14:30, not at 15:00." is about the plan in the document. "I woke up at 14:30" is not.
export const plan=/\b(?:starts?|begins?|meet|meets|opens?|closes?|ends?|finish(?:es)?|takes? place|happens?|leaves?|arrives?|comes?|celebrate|turns?|turning|turned|costs?|pay|pays|lives?|works?|worked|due|off|there|call|reach|contact|said|meant|have|has|had|need to be)\b|(?<![א-ת])(?:מתחיל(?:ה|ים|ות)?|נפגש(?:ים|ות)?|נפגשת|פותחים|פתוחה?|נפתח(?:ת)?|סוגרים|סגורה?|נסגר(?:ת)?|מסתיי(?:ם|מת)|נגמר(?:ת)?|מסיימים|יוצאים|מגיעים|באים|חוגג(?:ת|ים)?|עולה|עולים|משלם|משלמת|משלמים|גר|גרה|גרים|עבד|עבדה|עובדת?|היה|הייתה|היתה|היו|יש|אמרתי|התכוונתי|בת|בן|להתקשר|להשיג)(?![א-ת])/iu
// What a sentence can start with that says how the document should be.
const naming=/(?:^|[\s'])(?:s|re|is|was|are|were|be|its|says?|reads?|meant|means?|say)(?: (?:actually|really|now|in fact|called|named|spelled|spelt|written|addressed|meant|made(?: out)?|about|for|from|by|with|to|at|in|on|of|the))*$/iu
const command=/^(?:(?:(?:write|put|use|say|type|enter|insert)(?: (?:the|her|his|my|this) (?:full |right |correct |new )?(?:names?|word|date|day|time|number|address|text))?|make it|make that|make this|(?:change|update|correct|fix|set|switch|turn) (?:it|that|this|(?:the|her|his|my) (?:full |last |first |family )?name) (?:to|into)|address (?:it|this|that|the \p{L}+) to|write (?:it|this) (?:for|to)|call (?:her|him|it|them|the \p{L}+)|name (?:her|him|it))(?: (?:for|to|about|the))*)$/iu
const hebrewNaming=/(?:^|\s)(?:זה|זאת|זו|הוא|היא|הם|הן|היה|הייתה|היתה|יהיה|תהיה|שיהיה|נקרא|נקראת|שמה|שמו|השם|להיות|להיקרא|כתוב|רשום|התכוונתי|הכוונה|לומר|להגיד|תשתמש|תשתמשי|תשתמשו|להשתמש|בשם|מדובר|מיועדת?|ממוען|ממוענת|קוראים(?: (?:לו|לה|להם|לזה|ל\p{L}+))?|אומרים|כותבים|תכתוב|תכתבי|תכתבו|נכתוב|נרשום|כתבו|כתבי|לכתוב|תרשום|תרשמי|תרשמו|רשמי|רשמו|לרשום|שים|שימי|שימו|תשים|תשימי|תשימו|לשים|תגיד|תגידי|תגידו)(?: (?:כתוב|רשום|בעצם|באמת|שם|בשביל|עבור|על|אל|עם|של|את|אודות|לגבי|מאת))*$/u
const onlyNouns=/^(?:ה(?![א-ת]*תי(?![א-ת]))[א-ת]{2,}|של|שלי|שלך|שלו|שלה|שלנו|בשביל|עבור|על|אל|עם|מאת|לגבי)(?: (?:ה(?![א-ת]*תי(?![א-ת]))[א-ת]{2,}|של|שלי|שלך|שלו|שלה|שלנו|בשביל|עבור|על|אל|עם|מאת|לגבי))*$/u
// "I gave it to", "נתתי את זה ל"
const object=/(?<![א-ת])(?:את (?:זה|זאת|זו)|אותו|אותה|אותם)(?![א-ת])/u
// "I need this for Noa Cohen" says whom the text is for. "I need it by Monday" is an errand.
const wants=/^(?:it|this|that|the (?:letter|e-?mail|mail|note|message|invitation|card|offer|invoice|document|text)) (?:goes|is going|should go|must go|has to go|will go) to$|^(?:i|we) (?:need|want|wanted|needed|asked for|would like) (?:it|this|that|them|one|the \p{L}+|a \p{L}+) (?:for|about|to be (?:for|about))$|^(?:אני |אנחנו )?(?:צריכה?|צריך|צריכים|רוצה|רוצים|רציתי|ביקשתי|הזמנתי) (?:(?:את )?(?:זה|אותו|אותה|ה?\p{L}+) )?(?:בשביל|עבור|על)$|^(?:תעשה|תעשי|עשה|עשי|תכתוב|תכתבי|תכין|תכיני|לעשות|לכתוב|להכין) (?:(?:את )?(?:זה|אותו|אותה|ה?\p{L}+) )?(?:בשביל|עבור|על)$/iu
const introduces=/^(?:i am|i'm|im|אני)$/iu
// "We are with Dina" is about us and not about the text.
const aboutUs=/^(?:i|we|you)(?:'(?:m|re)| am| are| was| were)(?: \p{L}+ly| now| still)* (?:with|at|by|in|on|from|for|about|to)(?!\p{L})/iu
export const says=(lead:string)=>!lead||introduces.test(lead)||wants.test(lead)||naming.test(lead)&&!aboutUs.test(lead)||command.test(lead)||onlyNouns.test(lead)||hebrewNaming.test(lead)&&(!object.test(lead)||/^(?:תכתוב|תכתבי|כתוב|תפנה|תפני|תמען)(?: |$)/u.test(lead))

// These ask for another kind of text or another language. That is not a correction.
const kinds=/^(?:(?:a|an|the|in|this|that|my|your) )*(?:doc|draft|flyer|page|schedule|file|version|listing|post|sign|form|contract|agreement|offer|invoice|announcement|letter|e-?mail|mail|story|poem|song|report|note|memo|list|table|essay|speech|summary|invitation|notice|pdf|word|docx|excel|document|flyer|poster|card|text|message|recipe|article|bullet points?|paragraphs?|prose|(?:in )?(?:hebrew|english|german|french|spanish|arabic|russian|italian|portuguese|chinese|japanese|american|british|dutch|polish|turkish|ukrainian|amharic)(?: english)?)s?$|^(?:ב|ל|ה)?(?:מכתב|מייל|סיפור|שיר|דוח|רשימה|טבלה|סיכום|הזמנה|הודעה|מסמך|נאום|כתבה|מאמר|פתק|נקודות|פסקאות|עברית|אנגלית|גרמנית|צרפתית|ספרדית|ערבית|רוסית|איטלקית|זכר|נקבה)$/iu
const general=/^(?:(?:the|a|her|his|my|our|their|new|old) )*(?:names?|dates?|days?|times?|phone(?: number)?|numbers?|e-?mail(?: address)?|address|price|rent|total|amount|title|word|text|person|street|road|place|location|venue|city|town|school|company|day of the week|weekday|month|year|signature|sender|signer|right|correct|true|good|bad|wrong|ok|okay|נכון|נכונה|מדויק|מדויקת|טוב|טובה|ה?(?:שם|שמות|תאריך|יום|שעה|טלפון|מספר|מייל|כתובת|מחיר|סכום|כותרת|מילה|טקסט|חתימה|חותם|שולח|שולחת|רחוב|מקום|מיקום|עיר|חברה|חודש|שנה))$/iu
const lengths=/^(?:pages?|paragraphs?|sentences?|lines?|words?|columns?|rows?|bullets?|items?|points?|sections?|chapters?|versions?|copies|copy|languages?|questions?|exercises?|examples?|tips?|steps?|reasons?|slides?|options?|ideas?|עמודים|עמוד|דפים|דף|פסקאות|פסקה|משפטים|משפט|שורות|שורה|מילים|מילה|עמודות|סעיפים|סעיף|נקודות|פרקים|גרסאות|עותקים|שאלות|תרגילים|דוגמאות|טיפים|שלבים|סיבות|שקפים|אפשרויות|רעיונות)$/iu

/** "14 Elm Street", "הרצל 21" */
export const flat=/,? (?:apartment|apt\.?|flat|unit|floor|דירה|קומה|כניסה) [\p{L}\d]+/iu
export const addressLike=(text:string)=>/\d/u.test(text)&&/[א-ת]{2}|\p{L}{3}/u.test(text)&&wordsIn(text).length<=8&&!/[,;]/u.test(text.replace(flat,''))&&!onlyValue(text)&&!valuesIn(text).some(value=>value.type!=='number')&&!lengths.test(valuesIn(text)[0]?.unit??'')


const lightOnly=/^(?:[\s,.;:()"'-]|(?<![\p{L}])(?:after|before|until|till|since|around|already|again|לפני|עד|מאז|בסביבות|לקראת|בערך|בסביבת|כבר|רק|עבור|the|on|at|in|from|to|by|for|of|about|is|was|a|an|it|it's|its|this|that|day|date|month|only|just|o'clock|sharp|per|each|every|month|week|year|hour|person|night|months|weeks|years|hours|days|percent|morning|afternoon|evening|noon|there|total|altogether|[בלמהוכש]{1,2}-?|ביום|ליום|מיום|יום|בשעה|לשעה|משעה|השעה|בתאריך|לתאריך|את|של|על|זה|הוא|היא|לחודש|בחודש|לשנה|לשבוע|לשעה|לאדם|ללילה|שנים|שנה|ימים|שעות|חודשים|שבועות|בבוקר|בערב|בצהריים|אחרי|הצהריים|בלילה|שם|סך|הכל|אצלנו|במשך)(?![\p{L}]))*$/iu
const outside=(text:string,values:Value[])=>values.reduceRight((rest,value)=>rest.slice(0,value.start)+' '+rest.slice(value.end),text)
/** The words around a value may only be small words and the thing that is counted. */
const nothingElse=(text:string,values:Value[])=>lightOnly.test(outside(text,values).replace(new RegExp('(?<![\\p{L}])(?:'+(values.map(value=>value.unit).filter(Boolean).join('|')||'(?!)')+')(?![\\p{L}])','giu'),' '))

function valuePair(rawWas:string,left:string,explicit:boolean):Omit<Wish&{kind:'values'},'he'>|undefined{
  let olds=valuesIn(rawWas),news=valuesIn(left)
  // "since the 5th, not the 3rd", "עד ה-29, לא עד ה-19"
  const only=(text:string,list:Value[])=>{
    const day=dayOnly(text)
    return day&&(!list.length||list.length===1&&list[0].type==='number'&&!list[0].unit&&list[0].start===day.start)?[day]:list
  }
  const dated=(list:Value[])=>list.length===1&&list[0].type==='date'
  // "on December 4, not on 3"
  const asDay=(list:Value[]):Value[]=>list.length===1&&list[0].type==='number'&&!list[0].unit&&/^\d{1,2}$/u.test(list[0].text)?[{...list[0],type:'date',day:Number(list[0].text),key:'?/'+list[0].text}]:list
  let oldOnly=only(rawWas,olds),newOnly=only(left,news)
  if(dated(newOnly)&&!dated(oldOnly))oldOnly=asDay(oldOnly);else if(dated(oldOnly)&&!dated(newOnly))newOnly=asDay(newOnly)
  if(dated(oldOnly)&&dated(newOnly)){olds=oldOnly;news=newOnly.map(value=>({...value,month:value.month??oldOnly[0].month,key:value.month===undefined&&oldOnly[0].month!==undefined?oldOnly[0].key.replace(/\d+$/u,String(value.day)):value.key}))}
  // "בשלישי, לא בשני" names two days without the word for day.
  const at=left.lastIndexOf(' ')+1,oldDay=hebrewDay(core(rawWas)),newDay=hebrewDay(left.slice(at)),day=(list:Value[])=>list.some(value=>value.type==='day')
  if(!day(olds)&&oldDay&&(newDay||day(news)))olds=[{type:'day',start:0,end:rawWas.length,...oldDay}]
  if(day(olds)&&!day(news)&&newDay)news=[...news.filter(value=>value.end<=at),{type:'day',start:at,end:left.length,...newDay}]
  // "from October 1, not September" and "מ-1 באוקטובר ולא בספטמבר" are about the same day of another month.
  const [month]=olds,[date]=news
  if(olds.length===1&&month.type==='month'&&!month.year&&news.length===1&&date.type==='date'&&date.month!==undefined&&date.day!==undefined&&!date.key.startsWith('n'))olds=[{...month,type:'date',day:date.day,key:month.month+'/'+date.day}]
  if(!olds.length||olds.length>3||!nothingElse(rawWas,olds)||/(?<!\p{L})(?:and a (?:half|quarter)|half|וחצי|ורבע)(?!\p{L})/iu.test(rawWas+' '+left))return
  const pairs:{was:Value,now:Value}[]=[]
  for(const was of olds){
    const same=news.filter(value=>value.type===was.type||was.type==='money'&&value.type==='number'||was.type==='number'&&(value.type==='money'||value.type==='time'))
    if(same.length!==1||olds.filter(value=>value.type===was.type).length>1)return
    let [now]=same
    // "There are seven of us" does not count "of".
    const counted=(unit?:string)=>unit&&!lightOnly.test(unit)||/^(?:years?|months?|weeks?|days?|hours?|שנים|שנה|ימים|שעות|חודשים|שבועות)$/u.test(unit??'')?unit:undefined
    // "four years, not three" and "at three, not four"
    const unit=counted(was.unit)??counted(now.unit)
    if(lengths.test(unit??''))return
    // "Change week 2 to 6 km" does not mean another week.
    const named=!counted(was.unit)&&counted(now.unit)&&was.type==='number'?rawWas.slice(0,was.start).match(/(?:^|\s)(\p{L}[\p{L}'-]+)\s+$/u)?.[1]:undefined
    if(named&&!light.has(fold(named)))return
    pairs.push({was:was.type==='number'?{...was,unit:counted(was.unit)??unit}:was,now:now.type==='number'?{...now,unit:counted(now.unit)??unit}:now})
  }
  const used=pairs.map(pair=>pair.now).sort((a,b)=>a.start-b.start)
  if(news.length!==used.length)return
  const lead=left.slice(0,used[0].start).replace(/(?:(?<![א-ת])[בלמהוכש]{1,2}-?|(?<!\p{L})(?:[בלמ]?יום|[בלמ]?שעה|[בלמ]?תאריך|on|at|the|an?)\s*)+$/iu,'').trim(),rest=left.slice(used[0].start)
  const inRest=used.map(value=>({...value,start:value.start-used[0].start,end:value.end-used[0].start})),after=outside(rest,inRest).trim()
  const behind=nothingElse(rest,inRest)?'':wordsIn(after).length<=3?after:undefined
  if(behind===undefined||explicit&&(behind||!says(core(lead))))return
  const label=left.slice(0,used[0].start).trim().match(/(?:^|\s)(\p{L}[\p{L}'"-]+)$/u)?.[1]
  const clock=[left.slice(0,used[0].start),rawWas.slice(0,olds[0].start)].some(text=>/(?:^|\s)(?:at|after|before|until|till|around|אחרי|לפני|עד|סביב|[בלמה]?שעה)\s*$/iu.test(text))||
    [rest.slice(inRest[0].end),rawWas.slice(olds[0].end)].some(text=>/^\s*(?:o'clock|sharp|in the (?:morning|afternoon|evening)|at night|בבוקר|בערב|בצהריים|אחרי הצהריים|אחר הצהריים|בלילה)/iu.test(text))
  return {kind:'values',pairs,lead,command:explicit,...(clock?{clock}:{}),...(behind?{rest:behind}:{}),...(label&&pairs[0].was.type==='number'&&!pairs[0].was.unit?{label}:{}),...(/(?<![א-ת])ב-?$/u.test(left.slice(0,used[0].start))?{at:true as const}:{})}
}

/** "Will Rich", "May Berg" and "לי ברק" begin with a word that is seldom a name. */
const lightName=(words:string[])=>words.length>1&&!!firstName(words[0])&&(hebrewText(words[0])?words.length===2&&familyName(words[1]):capitals(words.slice(0,2)))
const replacing=/^(?:(?:please|just|now|and|then|also|can you|could you|would you|i want to|let's) )*(?:replace|change|swap(?: out)?|substitute|exchange|turn|rename|correct|fix|update|edit)(?!\p{L})|^(?:(?:בבקשה|רק|עכשיו|אז|גם|אפשר|תוכלי?|אני רוצה|אבקש) )*(?:להחליף|תחליפ[יו]|תחליף|החלף|החליפ[יו]|לשנות|תשנ[היו]|שנ[היו]|לתקן|תתקן|תתקנ[יו]|תקן|תקנ[יו]|לעדכן|תעדכן|תעדכנ[יו])(?![א-ת])/iu
const namingWord=/^(?:is|was|are|were|be|it's|its|that's|called|named|spelled|spelt|written|should|must|says?|reads?|meant|actually|really|addressed|write|put|use|make|replace|change|קוראים|נקראת?|הוא|היא|זה|זו|זאת|צריך|צריכה|אמור|אמורה|להיות|כתוב|תכתוב|תכתבי|התכוונתי|שמה|שמו|השם)$/iu
const onlyPerson=(words:string[])=>isPerson(words)&&nameOf(words).length===words.length
const smallWord=/^(?:an?|the|in|on|at|to|for|from|with|by|of|about|until|till|my|our|your|his|her|their|its|this|that|these|those|את|של|על|אל|עם|עבור|בשביל|אצל|לפני|אחרי|עד)$/iu
/** Does the new wording go over the whole passage? "the blue door" for "the red door" does, "blue" does not. The number of words that stay, or nothing. */
function covers(given:string[],typed:string[],shorter:boolean){
  const bare=(word:string)=>fold(word).replace(/^["'(]+|["').,;:!?]+$/gu,''),a=given.map(bare),b=typed.map(bare),least=Math.min(a.length,b.length)
  let front=0,end=0
  while(front<least&&a[front]===b[front])front++
  while(end<least-front&&a.at(-1-end)===b.at(-1-end))end++
  const was=given.slice(front,given.length-end),now=typed.slice(front,typed.length-end),both=front>0&&end>0
  // Without a word in common at both ends, the new wording may only be about a part of the passage.
  const sure=both||!was.length||was.length===1&&now.length>0||(now.length?onlyPerson(was)&&onlyPerson(now)||was.length===now.length&&!!valuePair(was.join(' '),now.join(' '),true):shorter)
  const same=front+end&&sure?front+end:a.length===b.length&&a.filter((word,i)=>word===b[i]).length*2>=a.length?1:0
  return {same,both}
}
const openEnd=/^(?:behind|under|over|near|between|after|before|and|or|but|is|are|was|were|be|has|have)$/iu
/** It says "the party is on March 3", it should be March 5. Only the mistake changes, the words around it stay. `before` stands in front of a new wording in quotation marks. */
function passage(was:string,before:string|undefined,tokens:string[],explicit:boolean,sentence:string,he:boolean):Wish|undefined{
  const typed=before!==undefined,said=tokens.join(' '),given=wordsIn(was),command=replacing.test(sentence)
  if(typed&&!explicit&&before&&!says(core(before))||was===said)return
  // Replace "…" with "…" means exactly this.
  if(typed&&command)return {kind:'phrase',was,now:said,sure:true,lead:before,quoted:true,letter:true,he}
  const starts=typed?[0]:tokens.map((_,i)=>i).filter(i=>!i||tokens.slice(0,i).some(word=>namingWord.test(word))&&says(core(tokens.slice(0,i).join(' ')))),last=(fits:(i:number)=>boolean)=>[...starts].reverse().find(fits),lead=(i:number)=>typed?before:tokens.slice(0,i).join(' ')
  const smallAt=(words:string[])=>words.findIndex(word=>!smallWord.test(word)),whole=(i:number):Wish=>({kind:'phrase',was,now:tokens.slice(i).join(' '),sure:true,lead:lead(i),quoted:true,he})
  // The whole passage once more, without the mistake
  const [best]=starts.map(i=>({i,...covers(given,tokens.slice(i),typed||command)})).sort((a,b)=>b.same-a.same||b.i-a.i)
  if(best?.same&&best.both)return whole(best.i)
  // One value or one person in the passage
  const values=valuesIn(was),pairs=values.flatMap(value=>{
    const front=smallAt(tokens),own=wordsIn(was.slice(0,value.start)),same=front>0&&tokens.slice(0,front).every((word,i)=>!own.length||fold(word)===fold(own[own.length-front+i]??''))
    return (valuePair(value.text,said,true)??(same?valuePair(value.text,tokens.slice(front).join(' '),true):undefined))?.pairs??[]
  }),alike=pairs.filter(pair=>pair.was.type===pair.now.type),[inside]=alike.length?alike:pairs
  if((alike.length||pairs.length)===1)return {kind:'phrase',was,now:said,sure:true,lead:lead(starts[0]),quoted:true,inside,he}
  const runs=given.flatMap((_,from)=>given.slice(from).map((_,i)=>({from,to:from+i+1,words:given.slice(from,from+i+1)}))),widest=(fits:(words:string[])=>boolean)=>{
    const found=runs.filter(run=>fits(run.words)),wide=found.filter(run=>!found.some(other=>other!==run&&other.from<=run.from&&other.to>=run.to))
    return wide.length===1?wide[0].words.map((word,i,all)=>i===all.length-1?word.replace(/[,;:]$/u,''):word):undefined
  }
  const person=(i:number)=>newName(tokens.slice(i+Math.max(0,smallAt(tokens.slice(i)))),typed||command?'':'למ'),named=last(i=>onlyPerson(person(i)))
  if(named!==undefined){
    const human=(words:string[])=>onlyPerson(words)&&(hebrewText(words[0])||capitals(words)),old=(he?widest(words=>words.length===person(named).length&&human(words)):undefined)??widest(human),bare=old&&withoutPrefix(old),who=bare&&personOf(bare.join(' ')),next=personOf(person(named).join(' '))
    if(who&&next)return {kind:'person',was:who,now:tidyName(next),old:bare.join(' '),sure:true,lead:lead(named),he}
  }
  if(best?.same)return whole(best.i)
  const shape=(words:string[])=>words.map(word=>/^\d/u.test(word)?'1':'a').join(''),street=(words:string[])=>addressLike(words.join(' '))&&!words.some(word=>light.has(fold(word)))&&(hebrewText(was)||capitals(words))
  const place=last(i=>street(wordsIn(core(tokens.slice(i).join(' ')))))
  if(place!==undefined){
    const now=wordsIn(core(tokens.slice(place).join(' '))),old=widest(words=>street(words)&&(!hebrewText(was)||shape(words)===shape(now)))
    if(old)return {kind:'phrase',was:old.join(' '),now:now.join(' '),sure:true,lead:lead(place),quoted:false,he}
  }
  // "the hall" for "in the garden" keeps the "in".
  const head=smallAt(given),at=typed||command&&!/^(?:it|that|this|should|must|is|to|זה|צריכה?|צריך)$/iu.test(tokens[0])?0:starts.find(i=>!tokens.slice(i).some(word=>namingWord.test(word)))??-1,rest=at<0?[]:tokens.slice(at),front=smallAt(rest)
  if(head>=0&&front>=0&&rest.length-front<6&&!openEnd.test(given.at(-1)!)&&!light.has(fold(given.at(-1)!))&&(given.length-head===1||command&&given.length-head===2)){
    const own=given.slice(0,head),fresh=rest.slice(0,front),same=fresh.every((word,i)=>fold(word)===fold(own[own.length-fresh.length+i]??''))
    return {kind:'phrase',was,now:[...(same||!own.length?own:fresh),...rest.slice(front)].join(' '),sure:true,lead:lead(at),quoted:true,he}
  }
  // The rest of the passage would be lost. The answer asks and names the exact command.
  return at>=0&&(typed||command)?{kind:'phrase',was,now:rest.join(' '),sure:false,lead:lead(at),quoted:true,he}:undefined
}
/** The old and the new wording. `left` still has its beginning: "The plumber is called Mr. Brown". */
const roadWord=/^[בלמ]?(?:רחוב|רח'|שדרות|שד'|דרך|סמטת|כיכר)$/u,aboutPlace=/^[ושב]{0,2}ה?(?:כתובת|מקום|מיקום|רחוב|מסיבה|פגישה|אירוע|חתונה|בית|דירה|משרד|הרצאה|שיעור|טקס|מפגש|ישיבה|תחנה|זה|זו|זאת|הוא|היא)$/u
const writes=/^(?:ת?כתוב|ת?כתבי|ת?כתבו|תרשום|תרשמי|רשום|רשמי|ת?שים|ת?שימי|ת?שימו|לכתוב|לשים|לרשום)$/u
const surname=/^(?:בן|בת|בר|אבו|אבן)$|(?:ביץ'?|סקי|צקי|שטיין|ברג|מן|באום|בלום|שווילי|יאן|סון|זון|נוב|קוב|ייב)$/u,twoWordTown=/^(?:בת|נס|הוד|זי?כרון|מעלה|אור|בני|נצרת|מצפה|מגדל|עין|נווה|נוה|שדה|יד|ניו|סן|לוס|צפון|דרום|מזרח|מערב|משרד|בניין|מתחם|סניף|היכל|חדר|כיתה|שכונת|רח')$/u
const vague=/^(?:something|anything|else|more|less|better|worse|other|different|nicer|shorter|longer|simpler|friendlier|stronger|softer|\p{L}+ly)$/iu
/** After these words a name stands without a preposition. */
const nameNext=/(?:^|\s)(?:עבור|בשביל|אל|עם|של|את|אצל|לגבי|בשם|קוראים (?:לה|לו)|נקראת?|(?:השם(?: של[א-ת]*(?: ה?[א-ת]+)?)?(?: ה?נכון)?|שמ[הו])(?: (?:הוא|היא|זה))?)$/u
/** "אני גרה בחיפה, לא בתל אביב" is about the person who writes and not about the place of the meeting. */
const placed=/^(?:in|at|from|to)$/u
const aboutMe=/^(?:i am|i'm|im|we are|we're)(?: (?:now|still))? (?:in|at|near|from|to)$|^(?:אני|אנחנו)(?: (?:עכשיו|עדיין))?$|^(?:i|we|he|she|they|אני|אנחנו|הוא|היא|הם|הן) (?:(?:now|still|עכשיו|עדיין) )?(?:live|lives|lived|work|works|worked|grew|was born|am from|is from|are from|גרה?|גרים|גרות|עובדת?|עובדים|עבדתי|גדלתי|נולדתי|נולדה?)(?!\p{L})/iu
/** `explicit` is 'cut' when the preposition before the new wording is already gone: "תשנה את דנה לנועה". */
/** 'The kindergarten is called "Rainbow", not "Little Steps"' has two complete names in quotation marks. */
const isCalled=/(?<!\p{L})(?:called|named|titled|(?:name|title)(?: of [^"]+)? (?:is|was|should be)|נקראת?|קוראים ל[א-ת]+|(?:ה?שם|ה?כותרת)(?: (?:של )?[א-ת]+)? (?:הוא|היא|זה|צריכה? להיות)|שמ[הו])(?: (?:now|actually|really|בעצם|עכשיו))? ?"[^"]+"$/iu
const peoples=/^(?:american|british|english|german|french|spanish|italian|russian|ukrainian|polish|romanian|hungarian|dutch|belgian|swiss|austrian|danish|swedish|norwegian|finnish|greek|turkish|arab|israeli|palestinian|jordanian|lebanese|syrian|egyptian|iraqi|iranian|persian|moroccan|tunisian|algerian|yemenite?|ethiopian|eritrean|sudanese|nigerian|kenyan|african|indian|pakistani|chinese|japanese|korean|vietnamese|thai|filipin[oa]|asian|australian|canadian|mexican|brazilian|argentin(?:e|ian)|chilean|colombian|cuban|portuguese|irish|scottish|welsh|czech|slovak|bulgarian|serbian|croatian|bosnian|albanian|georgian|armenian|european|jewish|jew|muslim|christian|catholic|protestant|orthodox|buddhist|hindu|druze|bedouin)$/iu
const tellsName=/(?<!\p{L})(?:called|named|spelled|spelt|written|addressed|signed|names?|says?|said|reads?|write|put|use|mean[st]?)(?!\p{L})|^(?:it|its|this|that|these|the (?:letter|document|text|e-?mail|mail|message|note|invitation|card|offer|invoice|recipient|reader|sender))(?!\p{L})(?!.*(?<!\p{L})(?:was|were|has|have|had)(?!\p{L}))|^(?:(?:no|sorry|please|and|but|so|actually|just|for|to|from|by|about|dear)(?: |$))+$/iu
/** "The correct day for the meeting is Tuesday" next to a plan for the staff */
export const occasion=/^(?:events?|meetings?|party|parties|appointments?|sessions?|class|classes|lessons?|courses?|workshops?|games?|shows?|concerts?|dinner|lunch|wedding|visits?|trips?|tours?|evening|talk|ה?(?:אירוע|פגישה|מפגש|מסיבה|ישיבה|שיעור|חוג|סדנה|הופעה|טיול|ארוחה|חתונה|ביקור|ערב|שיחה))$/u
/** "The bus was late, not Sami." and "My husband is in London, not Dana." say how or where somebody is, and not how he is called. `stands` looks for "in Dana" in the document. */
function describes(lead:string,words:string[],old:string[],joint:string|undefined,stands:(word:string)=>boolean){
  // "Mr. Haddad came late, not Sami." and "Noa works at the bank, not Samia Haddad."
  if(!lead&&(isTitle(words[0])||/^\p{Lu}/u.test(words[0])&&!!firstName(fold(words[0])))&&words.slice(isTitle(words[0])?2:1).some(word=>/^\p{Ll}/u.test(word)&&!firstName(fold(word))&&!familyName(fold(word))&&!/^(?:de|da|di|del|della|van|von|der|den|la|le|el|al|bin|ben|ibn|abu|and|of)$|['’-]\p{Lu}/u.test(word)))return true
  // "The bus was on Monday, not Sami."
  if(valuesIn(words.join(' ')).some(value=>/^(?:day|date|time|money|percent|phone|email)$/u.test(value.type)))return true
  // "The letter came from the bank, not from Sami.", "it's funny, not rose"
  if((isPerson(old)||/^\p{Lu}/u.test(old[0])||!!firstName(fold(old[0])))&&!words.some(word=>/[\p{Lu}\d]/u.test(word)||firstName(fold(word))||familyName(fold(word)))&&/(?:^|\s)(?:the|a|an)$|^(?:it|this|that)(?:'s| is)$/iu.test(lead))return true
  // "It's in London, not Ms. Nguyen."
  if(/(?:^|\s)(?:in|at|near)$/iu.test(lead)&&isPerson(old)&&!isPerson(words)&&!['in','at','near'].some(stands))return true
  if(!lead||tellsName.test(lead)||command.test(lead)||wants.test(lead))return false
  const before=lead.match(/(?:^|\s)(in|at|near|from|has|have|had)$/iu)?.[1].toLowerCase()
  if(before){
    // "The party is at Oak Park, not Riverside Park."
    if(placeWord.test(old.at(-1)!)||wordsIn(lead).some(word=>occasion.test(fold(word))))return false
    if((before==='from'?['from','in','at']:['in','at','near']).some(word=>stands(word)||word===joint&&word!=='from'))return false
    if(before!=='from'||!joint)return true
  }
  if(firstName(words[0])&&!peoples.test(words[0])||isTitle(words[0]))return false
  return peoples.test(words.at(-1)!)||!words.some(word=>/[\p{Lu}\d]/u.test(word))
}
const hebrewPeoples=/^(?:איטלקי|גרמני|צרפתי|אמריקאי|אמריקני|בריטי|אנגלי|ספרדי|רוסי|אוקראיני|פולני|רומני|הונגרי|הולנדי|בלגי|שוויצרי|אוסטרי|יווני|טורקי|ערבי|ישראלי|פלסטיני|ירדני|לבנוני|סורי|מצרי|עיראקי|פרסי|איראני|מרוקאי|תוניסאי|תימני|אתיופי|הודי|סיני|יפני|קוריאני|יהודי|מוסלמי|נוצרי|דרוזי|בדואי|צמחוני|טבעוני|דתי|חילוני)(?:ה|ת|ם|ים|ות)?$/u
/** "הנהג אשם, לא דנה", "אני באה במקום דנה", "זה בשבילי, לא בשביל דנה", "מר חדאד גרמני, לא דנה": no list knows such a name. */
function hebrewDescribes(lead:string,words:string[],old:string[],prefix:string,alike:boolean){
  const titled=isTitle(words[0]),name=titled?words.slice(1):words,strange=name.filter((word,i)=>!familyName(word)&&!firstName(word)&&!(i&&surname.test(word)))
  if(!strange.length||name.length===old.length&&old.length>1&&fold(name.at(-1)!)===fold(old.at(-1)!))return false
  // "גברת לוי יאחר, לא תום כהן": the family name comes last.
  if(titled)return !prefix&&!lead&&name.length>1&&!firstName(name[0])&&(name.length>old.length-1||!isTitle(old[0])||!!familyName(name[0]))&&!/^(?:אבו|אבן|בת|אל|דה|ואן|פון)$/u.test(name[0])
  // "בעלי יאחר במקום ורד", "מאיה לוי יאחר במקום סמי"
  if(!lead&&!prefix&&name.length>1&&(name.length>old.length&&strange.length===name.length||!firstName(name[0])&&/^(?:בעלי|בעלה|אשתי|אשתו|אחי|אחיו|אחיה|אחותי|אחותו|אחותה|אמי|אימי|אמו|אמה|אבי|אביו|אביה|בני|בנו|בנה|בתי|בתו|בתה|חמותי|חברי|חברתי)$/u.test(name[0])||
    name.length>2&&!!firstName(name[0])&&!!familyName(name[1])&&strange.includes(name[2])))return true
  return !alike||strange.some(word=>ordinaryWord(word)||hebrewPeoples.test(word))||!prefix&&!/(?<![א-ת])[הבש]?(?:שם|שמ[הוי]|קוראים|נקראת?)(?![א-ת])/u.test(lead)&&(onlyNouns.test(lead)||/(?:^|\s)(?:הוא|היא|הם|הן|אני|היה|הייתה|היתה|היו|יהיה|תהיה)$/u.test(lead))
}
function pair(rawWas:string,left:string,explicit:boolean|'cut',known:Known,sentence:string):Wish|undefined{
  const he=hebrewText(rawWas+left),values=valuePair(rawWas,left,!!explicit)
  if(values)return {...values,he}
  let was=core(rawWas)
  // "My number is not 555-0142" and "free, not $20" are for the model.
  const inside=valuesIn(was)
  if(!unquote(was)&&inside.length&&nothingElse(was,inside))return
  const quotedWas=unquote(was)
  if(quotedWas)was=quotedWas
  // ברכה is a greeting and also a name.
  if(!was||was.length>90||kinds.test(was)||kinds.test(core(left))&&!(firstName(core(left))&&onlyPerson(wordsIn(was)))||general.test(was))return
  // "It is wrong that my phone is 0507654321."
  if(!quotedWas&&/^(?:it|this|that|these|those|there|here|he|she|they|we|you|i|everything|something|nothing|זה|זאת|זו|הוא|היא|הם|הן|אני|אנחנו|אתה|הכו?ל|משהו|פה|כאן|שם)$/iu.test(was))return
  // "The deposit should be 500" names the thing and not its old value.
  if(!valuesIn(was).length&&valuesIn(left).length&&nothingElse(core(left),valuesIn(core(left))))return
  // for Noa, not for Dana
  const joint=rawWas.trim().match(/^(for|to|at|on|in|from|about|with|by|of|בשביל|עבור|על|אל|עם|של|את|אצל|לגבי)\s/iu)?.[1].toLowerCase()
  let words=wordsIn(was),prefix='',shared=-1,people=false
  if(hebrewText(was)&&!quotedWas){
    // "כדור אחד" is one pill and not Dor.
    const bareWords=/^(?:אחד|אחת|נוסף|נוספת|אחר|אחרת)$/u.test(words[1]??'')?words:withoutPrefix(words)
    if(bareWords[0]!==words[0])prefix=words[0].slice(0,words[0].length-bareWords[0].length)
    else if(/^[ולבמכש]/u.test(was)&&(known(was)?words.length>1&&groupWord.test(words[0].slice(1))&&known(was.slice(1),true):known(was.slice(1))))prefix=was[0]
    if(prefix){words=[words[0].slice(prefix.length).replace(/^-/u,''),...words.slice(1)];was=words.join(' ')}
  }
  if(!unquote(left.trim()))left=left.replace(behind,'')
  left=left.replace(/ (?:with|without) (?:(?:a|an|one|two|double) )?"?\p{L}{1,2}"?(?: (?:at the end|in the middle))?$| (?:עם|בלי) (?:שתי |שני )?[א-ת]'?(?: אחת| אחד| בסוף| באמצע)?$/iu,'')
  const tokens=wordsIn(left.replace(/[,;]?\s*(?<!\p{L})(?:[Aa]nd |[Bb]ut )?(?:[Ii]t|[Tt]hat|[Tt]his|he|she)(?:'s| is| was)?$|[,;]?\s*(?<![א-ת])ו?(?:זה|זאת|זו|היא|הוא)$/u,'').replace(/[,;:]+$/u,''))
  if(!tokens.length)return
  let lead='',now='',twin='',doubt=false,quoted=unquote(left.replace(/^[^"]*(?="[^"]+"$)/u,''))
  // "the party is on March 3" is longer than the mistake in it.
  if(quotedWas&&words.length>1&&!(quoted&&isCalled.test(left.trim()))&&!(onlyPerson(words)&&(!he||words.length<3||known(was)==='person')))return passage(was,quoted?left.slice(0,left.lastIndexOf('"'+quoted)).trim():undefined,quoted?wordsIn(quoted):tokens,!!explicit,sentence,he)
  if(quoted){now=quoted;lead=left.slice(0,Math.max(0,left.lastIndexOf('"'+quoted))).trim()}
  else{
    // "זה למשפחת לוין, לא למשפחת ברג": the new name begins with the same word. "הדוד יוסי, לא הדוד משה" is about two people, and "הדוד" stays.
    const less=(word:string)=>/^[ולבמכש]/u.test(word)?word.slice(1):''
    shared=he&&words.length>1&&!firstName(words[0])&&!/^(?:אבו|אבן|אום|בת|אל)$/u.test(words[0])?tokens.findIndex((word,i)=>i<tokens.length-1&&(word===words[0]||less(word)===words[0]||less(words[0])===word)):-1
    if(shared>=0){
      if(tokens[shared]===less(words[0])){words=[tokens[shared],...words.slice(1)];was=words.join(' ')}
      tokens[shared]=words[0]
    }
    // "It is for the Levin family, not the Berg family": the same word stands behind both names.
    const noun=words.at(-1)!,ofName=(word:string)=>/^\p{Lu}/u.test(word)&&!light.has(fold(word))
    if(!he&&words.length>1&&tokens.length>1&&fold(noun)===fold(tokens.at(-1)!)&&(groupNoun.test(noun)||/^\p{Ll}/u.test(noun))&&words.slice(0,-1).every(ofName)&&ofName(tokens.at(-2)!)){
      let from=tokens.length-2
      while(from&&(/^(?:van|von|de|da|di|del|della|der|den|la|le|el|al|bin|ben|ibn|du|ter|ten|st\.?)$/iu.test(tokens[from-1])||ofName(tokens[from-1])&&words.length>tokens.length-from))from--
      const before=tokens.slice(0,from).join(' ').replace(/(?:^| )the$/iu,'')
      return {kind:'phrase',was,now:tokens.slice(from).join(' '),sure:!before||onlySmallWords(before)||says(core(before))||!!joint,lead:before,quoted:false,named:true,he}
    }
    people=shared>=0&&!isTitle(words[0])&&!groupWord.test(words[0])&&!groupWord.test(less(words[0]))&&!!firstName(words[1])&&!!firstName(tokens[shared+1])
    // The words after "is", "is called" or "for" are the new name.
    const joined=joint?tokens.map(fold).lastIndexOf(joint):-1
    const starts=joined>=0&&joined<tokens.length-1?/^(?:the|our|my|your|his|her|their)$/iu.test(tokens[joined+1])&&joined<tokens.length-2?[joined+1,joined+2]:[joined+1]:tokens.map((_,i)=>i)
    // "Bring Alexa, not Alex." asks somebody to do something. Behind "change … to" every word belongs to the name.
    // "Correct Noa, not Dana Levi." can mean that Noa's name is wrong.
    const front=he?{words:0,doubt:false}:replacing.test(sentence)?tokens.length>1&&changeWord.test(tokens[0])&&!!firstName(tokens[1])?{words:1,doubt:true}:{words:0,doubt:false}:opening(tokens,words,!!explicit)
    // "הפגישה בחיפה, לא בתל אביב": both places stand behind the same short word.
    // "מאיה במקום מאור" next to "היי מאור," and "אור נגר": both are whole names. "מדנה במקום מאור" is about Or.
    const whole=words.length===1&&!!known(was)&&!!firstName(was)&&((' '+sentence+' ').includes(' את '+was+' ')||tokens.some(word=>word[0]===was[0]&&!!firstName(word)))
    twin=!he||whole||shared>=0||groupWord.test(words[0])||isPerson(words)?'':/^[בלמ]$/u.test(prefix)?prefix:!prefix&&/^[בלמ][א-ת]/u.test(was)&&!!known(was.slice(1))?was[0]:''
    const fits=starts.filter(i=>{
      const tail=tokens.slice(i)
      if(i<front.words||twin&&tail[0]?.[0]!==twin)return false
      if(tail.length>7||tail.some(word=>namingWord.test(word))||!tail.length)return false
      if(prefix&&!tail[0].startsWith(prefix)&&!knownFirst(tail[0])&&!isTitle(tail[0]))return false
      // "קוראים לו איתי": the same word is also "with me".
      return !light.has(fold(tail[0]))||joined>=0||lightName(tail)||he&&tail.length===1&&!!firstName(tail[0])&&/(?:קוראים (?:לו|לה)|נקראת?|שמ[הו]|השם(?: של[א-ת]*(?: ה?[א-ת]+)*)?)(?: (?:הוא|היא|זה))?$/u.test(tokens.slice(0,i).join(' '))
    })
    const named=fits.filter(i=>says(tokens.slice(0,i).join(' ').replace(/(?:^| )(?:the|a|an)$/iu,'')))
    // A known first name, a title or a capital letter shows where the name begins.
    // "למרות דינה, לא דנה": with a name behind it "למרות" is no Ruth.
    const inFrontOfName=(i:number)=>he&&i<tokens.length-1&&tokens.length-i>words.length&&!firstName(tokens[i])&&!isTitle(tokens[i])&&!beforeTitle.test(tokens[i])&&!!knownFirst(tokens[i+1])
    const looksNamed=(i:number)=>!inFrontOfName(i)&&isPerson(tokens.slice(i),words.length===1?words:undefined)||i<tokens.length-1&&beforeTitle.test(tokens[i])||!he&&capitals(tokens.slice(i))&&tokens.slice(i).some(word=>/\p{Lu}/u.test(word))
    const begins=fits.find(i=>looksNamed(i)&&says(tokens.slice(0,i).join(' ')))??fits.find(looksNamed)
    const close=(list:number[])=>[...list].sort((a,b)=>Math.abs(tokens.length-a-words.length)-Math.abs(tokens.length-b-words.length)||a-b)[0]
    if(twin&&!fits.length)return
    // "בשבילם בירושלים" has two words with this letter, and so do "בבית בלום" and "בשני במאי".
    const small=words.filter((word,i)=>word[0]===twin||!i&&!!prefix).length,ofPlace=!!twin&&hebrewPlace.test(tokens[fits[0]])
    // "רבי עקיבא 53, לא השקד 19": a street can begin with the name of a person.
    // "שימי חדר 6 במקום חדר 4" begins with a verb and not with Shimi.
    // "הכתובת רחוב הגן 12" begins with "רחוב", and "הכתובת" is no part of "הגן 12" either.
    const street=he&&addressLike(was)?tokens.findIndex(word=>roadWord.test(word)):-1,road=street>=0?street:he&&addressLike(was)?named.find(i=>!writes.test(tokens[i])&&!aboutPlace.test(tokens[i])):undefined
    let at=shared>=0?shared+(people?1:0):twin?ofPlace?fits[0]:fits.at(-small)??fits[0]:road??begins??(named.length?he?close(named):named[0]:prefix||joined>=0?close(fits):undefined)
    if(at===undefined){
      // "for the new manager, not Dana Levi"
      const from=tokens.map((_,i)=>i).filter(i=>i>0&&!/^the$/iu.test(tokens[i-1])&&!namingWord.test(tokens[i])&&says(tokens.slice(0,i).join(' '))).at(-1)
      if(from===undefined||!isPerson(words)||tokens.length-from>6)return
      return {kind:'phrase',was,now:tokens.slice(from).join(' '),sure:false,lead:tokens.slice(0,from).join(' '),quoted:false,he}
    }
    // "The teacher Dina, not the teacher Dana" and "הדוד יוסי, לא הדוד משה": the word in front stays.
    let both=Math.min(at,words.length-1)
    while(both&&tokens.slice(at-both,at).some((word,i)=>fold(word)!==fold(words[i])))both--
    // "אבו חוסיין במקום אבו עלי": both names begin with "אבו".
    if(both&&/^(?:אבו|אבן|אום|בת|אל)$/u.test(words[both-1])){at--;both--}
    if(both){words=words.slice(both);was=words.join(' ')}
    lead=tokens.slice(0,at-both).join(' ').replace(both?/(?:^| )(?:the|our|my|your|his|her|their)$/iu:/$^/u,'');doubt=!at&&front.doubt||!!twin&&fits.length>small&&!ofPlace
    // "בשני במאי" next to "בראשון במאי" keeps its first letter, although שני is a name.
    const rest=tokens.slice(at),same=he&&!prefix&&/^[ולבמכש]/u.test(was)&&rest[0]?.[0]===was[0]&&!isPerson(words)&&!!known(was)
    now=(shared>=0||same&&!twin?rest:twin?[rest[0].slice(1).replace(/^-/u,''),...rest.slice(1)]:newName(rest,explicit==='cut'?'':nameNext.test(lead)?changesName.test(lead)?'ל':'':'למ',prefix)).join(' ')
  }
  if(twin&&!quoted){if(!prefix){was=was.slice(1).replace(/^-/u,'');words=wordsIn(was)}}
  // "בפארק הירקון, לא גן סאקר": the short word in front does not belong to the name of the place.
  else if(he&&!quoted&&hebrewPlace.test(words[0])&&/^[בלמ]/u.test(now)&&!/^[בלמ]/u.test(was)&&!isPerson(wordsIn(now))){
    if(!/^(?:בית|באר|בנק|מלון|מרכז|מסעדת|מוזיאון|מכללת|מועדון|מושב|מגרש|מכבי|מתנ"ס)$/u.test(wordsIn(now)[0])){
      if(!hebrewPlace.test(wordsIn(now)[0].slice(1)))return
      now=now.slice(1)
    }
  }
  if(!now||fold(now)===fold(was)&&now===was)return
  // "בירושלים מחר, לא בתל אביב": the second word need not belong to the place.
  const [head,...further]=wordsIn(now)
  if(he&&!quoted&&!explicit&&!isPerson(words)&&!(valuesIn(was).length&&valuesIn(now).length)&&(further.some(word=>ordinaryWord(word)||light.has(word))&&!(shared>=0&&further.length<words.length)||(twin||hebrewPlace.test(words[0]))&&further.length&&!hebrewPlace.test(head)&&!twoWordTown.test(head)))doubt=true
  // "Daniel joins" and "נועה כהן דחוף" have a word behind the name.
  const all=wordsIn(now),nowWords=quoted||!isPerson(words)&&known(was)!=='person'&&!(he&&firstName(words[0])&&firstName(all[0]))?all:nameOf(all),cut=nowWords.length<all.length
  if(cut)now=nowWords.join(' ')
  // "סבא לוקח שני כדורים ב-8:00, לא כדור אחד" says the whole sentence again.
  if(!quoted&&!explicit&&!isPerson(words)&&known(was)!=='person'&&nowWords.length>words.length+2)doubt=true
  // "Not for Mr. Berg, for Mr. Hill"
  const told=!quoted&&(he?(isTitle(words[0])||!!firstName(words[0]))&&hebrewText(now)&&hebrewDescribes(lead,nowWords,words,prefix,!joint||tokens.map(fold).includes(joint)):describes(lead,nowWords,words,joint,word=>!!known(word+' '+was)))
  const clear=!doubt&&!told&&(explicit?says(core(lead))||!lead||onlySmallWords(lead):says(lead)||!!joint&&fold(lead)===joint||!isPerson(words,nowWords)&&plan.test(lead))
  if(quotedWas&&(quoted||explicit)){
    // Quotation marks mean exactly this text. "I" and "we" need the whole sentence changed.
    if(light.has(fold(was))||was.length<2)return
    return {kind:'phrase',was,now,sure:clear,lead,quoted:true,...(quoted?{letter:true as const}:{}),he}
  }
  if(addressLike(was))return addressLike(now)?{kind:'phrase',was,now,sure:true,lead,quoted:false,he}:undefined
  const side=sideOf(lead,joint,prefix)
  // "Penny Lane" is a street, and "Dear Penny Lane" is not.
  // "Dana Park" is a person when the text also says "Dana" or "Ms. Park", and "in Victoria Park" is a place.
  const human=()=>known(was)==='person'&&!/(?:^| )(?:in|at|near|behind|through)$/iu.test(lead)&&!(placeWord.test(words.at(-1)!)&&fold(words.at(-1)!)===fold(nowWords.at(-1)!))
  // "קוראים לו איתי, לא איתן": both can be words, and the sentence is about a name.
  const called=he&&words.length===1&&nowWords.length===1&&!!firstName(words[0])&&!!firstName(nowWords[0])&&(people||/(?:קוראים (?:לו|לה)|נקראת?|שמ[הו]|השם(?: של[א-ת]*(?: ה?[א-ת]+)*)?)(?: (?:הוא|היא|זה))?$/u.test(lead))
  if((isPerson(words,nowWords)||called||human())&&(hebrewText(was)||capitals(words)||!!firstName(words[0])||isTitle(words[0])||!!known(was))){
    const old=personOf(was),next=personOf(now),strange=nowWords.some((word,i)=>light.has(fold(word))&&!(i===0&&(lightName(nowWords)||!he&&nowWords.length<2&&!!firstName(word)&&/^\p{Lu}/u.test(word)&&says(lead))))||!!old&&old.title===''&&hebrewPlace.test(nowWords[0])
    if(!old)return
    const lower=!hebrewText(now)&&!capitals(nowWords)&&!isPerson(nowWords)&&!(nowWords.length>1&&isTitle(nowWords[0]))
    // "Noa is bringing the cake, not Dana."
    const doer=lower&&lead.match(/^(\p{Lu}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*)?)(?:['’]s| is| was| will be)$/u)?.[1],acts=doer&&firstName(wordsIn(doer)[0])?personOf(doer):undefined
    if(acts)return {kind:'person',was:old,now:tidyName(acts),old:was,sure:false,lead,he}
    if(!next||strange||lower)return {kind:'phrase',was,now:lower&&nowWords.length===1&&known(was)?fullName(tidyName({title:'',given:[now],family:[]})):now,sure:false,lead,quoted:false,he}
    // A Hebrew word that is no known name needs the same number of words, as in "קוראים לה זוהרית, לא דנה".
    // "Fetch Alexa, not Alex" and "יעל מתעכבת, לא אור" have more words than the old name, and no list knows them.
    // "נועה המורה", and without a word such as "זה" in front also "נועה אלקובי", can be more than a name or less.
    const unknown=hebrewText(now)&&!(nowWords.length===words.length&&words.length>1&&fold(nowWords.at(-1)!)===fold(words.at(-1)!))?nowWords.filter((word,i)=>!familyName(word)&&!firstName(word)&&!(i&&surname.test(word))):[]
    // "נועה שרה, לא דנה": Noa sings, or she is called Noa Sarah.
    const extra=!explicit&&!isTitle(nowWords[0])&&(hebrewText(now)?words.length<2&&nowWords.length===2&&/^(?:שרה|טובה|עדינה|נעימה|מאירה|עליזה|שמחה)$/u.test(nowWords[1])||unknown.length>0&&(nowWords.length>words.length||!lead&&!prefix||nowWords.slice(1).some(word=>unknown.includes(word)&&(/^מ?ה[א-ת]{3,}$/u.test(word)||/^ו/u.test(word)&&!!knownFirst(word.slice(1))))):nowWords.length>words.length&&!firstName(nowWords[0]))
    const likely=!extra&&(!hebrewText(now)||isPerson(nowWords)||nowWords.length===words.length&&!/^ה/u.test(nowWords[0]))
    return {kind:'person',was:old,now:tidyName(next),old:was,sure:clear&&likely&&!cut,...(cut?{cut:true as const}:{}),...(side?{side}:{}),lead,he}
  }
  const stands=known(was),typed=!hebrewText(was)&&capitals(words)
  if(!stands&&!typed)return
  const two=(list:string[])=>list.length>1&&list.length<4&&capitals(list)&&!placeWord.test(list.at(-1)!)&&!list.some(word=>/\d/u.test(word)||/^(?:of|the|and|&|at|for)$/iu.test(word))
  if(!he&&stands==='name'&&two(words)&&two(nowWords)){
    const old=personOf(was),next=personOf(now)
    if(old&&next)return {kind:'person',was:old,now:next,old:was,sure:clear||!!joint&&!told,lead,he,loose:true}
  }
  // "It is the boiler, not the heating." and "It should say boiler instead of heating."
  if(!hebrewText(was)&&stands==='words'&&!typed){
    const literal=explicit?/\b(?:words?|phrase|term|say|says|read|reads|write|written)\b/iu.test(sentence):/^(?:(?:for|to|at|on|in|from|about|with|by|of) )?the\s/iu.test(rawWas.trim())&&/(?:^|\s)the\s+\S+(?: \S+)?$/iu.test(left)&&says(lead.replace(/(?:^| )the$/iu,''))
    return literal&&words.length<=3&&nowWords.length<=3&&!words.some(word=>light.has(word))&&!nowWords.some(word=>light.has(word)||vague.test(word))?{kind:'phrase',was,now,sure:true,lead,quoted:false,once:true,he}:undefined
  }
  if(!hebrewText(was)&&stands!=='name'&&!typed)return
  if(nowWords.length>words.length+3||nowWords.some((word,i)=>i===0&&light.has(fold(word))))return
  // In Hebrew every word can be a name. One word alone needs a sentence about a name.
  if(hebrewText(was)&&words.length===1&&!/(?:קוראים|נקרא|נקראת|שמה|שמו|השם|שם)(?: |$)/u.test(lead)&&!explicit&&stands!=='street')return
  // "רחוב הזית במקום הדקל" and "כתבת פיצי במקום מיצי" are clear.
  if(hebrewText(was)&&words.length===1&&explicit&&stands!=='name'&&stands!=='street'&&!/^(?:רחוב|רח'|שדרות|סמטת|כיכר|פארק|גן) /u.test(now)&&!(nowWords.length===1&&was.length>2&&now.length>2&&distance(fold(was),fold(now))<(was.length>5?3:2)))return
  return {kind:'phrase',was,now:!hebrewText(now)&&now===now.toLowerCase()&&stands==='name'?now.replace(/(?<!\p{L})\p{Ll}(?=\p{L}{2})/gu,letter=>letter.toUpperCase()):now,sure:(clear||!!joint&&!told)&&!aboutMe.test(lead),lead,quoted:false,...(shared>=0&&nowWords.length>1&&(!!familyName(words[1])||!!firstName(words[1]))?{named:true as const}:{}),...(twin||placed.test(joint??'')||/(?:^|\s)(?:in|at|near|from|to)$/iu.test(lead)?{place:true as const}:{}),...(side?{side}:{}),he}
}
const jobs=/(?:^|\s)(?:teacher|principal|librarian|director|manager|coach|coordinator|doctor|nurse|dentist|vet|secretary|landlord|landlady|tenant|neighbou?r|lawyer|accountant|plumber|captain|president|chair|editor|student|pupil|guide|driver|boss|agent|recipient|addressee|customer|client)$|^(?:מורה|גננת|מנהלת?|ספרנית?|רופאה?|אחות|מזכירה?|שכנה?|עורכת|מאמנת?|מדריכה?|רכזת?|תלמידה?|נהגת?|נמענת?|לקוחה?|דיירת?|וטרינרית?)$/iu
/** Is the sentence about the person who gets the letter, or about the one who signs it? */
function sideOf(lead:string,joint:string|undefined,prefix:string):Side|undefined{
  if(/(?<!\p{L})(?:my (?:(?:full|real|first|last|own) )?name|i am|i'm|signed|signature|sender|signs|(?:ה)?שם שלי|שמי|אני|קוראים לי|חתומה?|ה?חתימה|השולחת?|הכותבת?)(?!\p{L})/iu.test(lead)||/(?:^|\s)(?:from|by|מאת)$/iu.test(lead)||/^(?:from|by)$/u.test(joint??'')||prefix==='מ')return 'signer'
  return /(?:^|\s)(?:for|to|dear|אל|עבור|בשביל|לכבוד)$/iu.test(lead)||/^(?:for|to|אל|עבור|בשביל)$/u.test(joint??'')||prefix==='ל'||/(?<!\p{L})(?:recipient|reader|addressee|נמענת?|מקבלת?)(?!\p{L})/iu.test(lead)?'reader':undefined
}
/** "noa cohen" gets its capital letters. */
function tidyName(who:Person):Person{
  const up=(word:string)=>hebrewText(word)||/\p{Lu}/u.test(word)?word:word.replace(/(?<!\p{L})\p{Ll}/gu,letter=>letter.toUpperCase())
  return {title:who.title&&up(who.title),given:who.given.map(up),family:who.family.map(word=>/^(?:ben|van|von|de|da|di|del|la|le|el|al)$/u.test(word)?word:up(word))}
}

const changeWord=/^(?:change|replace|swap|correct|fix|update|switch|turn|rename|edit|exchange)$/iu
const changing='(?:change|replace|swap(?: out)?|correct|fix|update|switch(?: out)?|turn|rename|edit|exchange)'
const hebrewChanging='(?:תחליפ[יו]?|תחליף|החלף|החליפ[יו]|להחליף|תשנ[היו]|שנ[היו]|לשנות|תתקן|תתקנ[יו]|תקן|תקנ[יו]|תיקנ[יו]|לתקן|תעדכן|תעדכנ[יו]|עדכן|עדכנ[יו]|לעדכן|תהפוך|תהפכ[יו]|להפוך)(?: לי)?'
const hebrewWriting='(?:תכתוב|תכתב[יו]|כתוב|כתב[יו]|לכתוב|תרשום|תרשמ[יו]|רשום|לרשום|שים|שימ[יו]|תשים|תשימ[יו]|לשים)'
const shouldSay='(?:(?:it|that|this|there) )?(?:should|must|has to|needs to|ought to|is supposed to) (?:be|say|read|have been)(?: called| spelled)?'
const hebrewShould='(?:(?:זה|שם|זו) )?(?:צריכ?ה?|צריך|אמורה?|חייבת?) (?:(?:להיות|להיקרא|להיכתב)(?: כתוב| רשום)?|(?:להשתנות|להתחלף|לעבור) ל-?)'

type Cut=[was:string,now:string,explicit:boolean|'cut']
/** "לוי" and "ברק" are names and not "to וי" and "with רק". */
const wholeName=(word:string)=>/^[לב][א-ת]/u.test(word)&&!!(firstName(word)||familyName(word))&&!firstName(word.slice(1))&&!familyName(word.slice(1))
const cuts=(text:string,between:RegExp,start?:RegExp,known?:Known):Cut[]=>[...text.matchAll(between)].filter(cut=>{
  const word=text.slice(cut.index).trim().split(' ')[0]
  return !start||!wholeName(word)&&!(known?.(text.slice(0,cut.index)+' '+word)&&!firstName(word.slice(1)))
}).map(cut=>[text.slice(0,cut.index),text.slice(cut.index+cut[0].length).replace(start??/^/u,''),start?'cut':true])
// "Replace the word heating with boiler" means exactly this word, as with quotation marks.
const wording=new RegExp('^('+changing+' )the (?:words?|phrase|term|expression) ([^"]{2,60}?) (to|with|by|into) (?:the (?:words?|phrase|term|expression) )?([^"]{2,60})$','iu')
const hebrewWordingChange=new RegExp('^('+hebrewChanging+' )(?:את )?ה(?:מילה|מילים|ביטוי|מונח) ([^"]{2,60}?) ([בל])(?:ה?(?:מילה|מילים|ביטוי|מונח) |-|(?=[א-ת]{2,}$))([^"]{2,60})$','u')
// "… and make it shorter" is a second request.
const more=/(?:,| and|, and|;| then) (?:also |then |please |to )*(?:add|make|write|correct|fix|change|update|remove|delete|drop|shorten|translate|rewrite|send|print|save|keep|put|tell|say|give|move|set|turn|check|recalculate|calculate|adjust|include|mention|sign|explain|create|convert|export|raise|lower|double) (?:\p{L}+)|(?:,| ו)(?:גם )?(?:ת(?:וסיפ?י?ף?|עש[הי]|כת(?:וב|בי)|תק[נן]י?|שנ[הי]|עדכ[נן]י?|מחקי?|סירי?|קצרי?|תרגמי?|שלחי?|דפיסי?|שמרי?|שאירי?|שימי?|גידי?|זיזי?|בדקי?|חשבי?|תאימי?|ורידי?|על[הי])|ל(?:הוסיף|עשות|כתוב|תקן|שנות|עדכן|מחוק|הסיר|קצר|תרגם|שלוח|הדפיס|שמור|חשב|בדוק)) \S/iu
const filling=[new RegExp('^(?:'+changing+'|fill(?: in| out)?|complete) (?:the )?(?:\\p{L}+ )?\\[([^\\]]{2,60})\\] (?:to|with|by|for|into|as) (.+)$','iu'),new RegExp('^(?:'+hebrewChanging+'|תמלא|תמלאי|מלא|מלאי|למלא) (?:את )?(?:ה\\p{L}+ )?\\[([^\\]]{2,60})\\] [בל]-?(.+)$','u')]
const instead=[/^(?:(?:please )?(?:put|write|use|enter|insert|type|add) )?(.+?) (?:instead of|in place of|for|into) (?:the )?\[([^\]]{2,60})\]$/iu,new RegExp('^(?:'+hebrewWriting+' )?(.+?) במקום (?:ה\\p{L}+ )?\\[([^\\]]{2,60})\\]$','u')]
/** "Replace [Your Full Name] with Noa Levi" names the empty place exactly. */
function placeholder(text:string):Wish|undefined{
  const [inside,said]=filling.map(form=>text.match(form)).find(Boolean)?.slice(1)??instead.map(form=>text.match(form)).find(Boolean)?.slice(1).reverse()??[]
  if(!inside||!said)return
  const now=unquote(said)??core(said),words=newName(wordsIn(now),filling.some(form=>form.test(text))?'':'ל'),values=valuesIn(now)
  if(unquote(said)||values.length===1&&nothingElse(now,values))return {kind:'blank',inside,now,he:hebrewText(text)}
  if(addressLike(now))return {kind:'blank',inside,now,he:hebrewText(text)}
  // "with my name" does not say the name.
  return (isPerson(words)||!hebrewText(now)&&capitals(words)&&words.length<5)&&!words.some(word=>light.has(fold(word)))?{kind:'blank',inside,now:hebrewText(now)?words.join(' '):fullName(tidyName(personOf(words.join(' '))??{title:'',given:words,family:[]})),he:hebrewText(text)}:undefined
}
const bareChange=new RegExp('^(?:(?:please|now|also|and|just) )*(?:'+changing+' (?:the (?:names?|date|day|time|price|rent|amount|phone(?: number)?|number|e-?mail(?: address)?) )?|'+hebrewChanging+' (?:את )?(?:ה?(?:שם|תאריך|שעה|מחיר|סכום|מספר|טלפון|מייל) )?)(.+)$','iu')
/** "תשנה את השם לשני": here the ל is "to". */
const changesName=new RegExp('^'+hebrewChanging+' (?:את )?ה?שם(?: של[א-ת]*(?: ה?[א-ת]+)?)?$','u')
/** "Replace Dana Levi." and "תשנה את דנה לוי" say what is there and not what should be there. */
function onlyOld(text:string,known:Known):Wish|undefined{
  const said=core(text.match(bareChange)?.[1]??''),value=valuesIn(said),he=hebrewText(text)
  if(!said||!known(said))return
  if(value.length===1&&nothingElse(said,value)&&value[0].type in {date:1,time:1,day:1,money:1,percent:1,phone:1,email:1})return {kind:'open',what:value[0].type as (Wish&{kind:'open'})['what'],he}
  return onlyPerson(wordsIn(said))?{kind:'open',what:'name',he}:undefined
}
/** "תשנה מיכל למיקה" names Michal, "תשנה מדנה לנועה" Dana. */
const fromWord=(text:string,first:string,known:Known)=>text.includes('מ-'+first)||!!known(first,true)||!known('מ'+first)&&!isTitle('מ'+first)&&!firstName('מ'+first)
const unclearOrder=/^(?:(?:נראה(?: לי)?|אני רואה|שמתי לב|ראיתי) ש)?(?:כתוב|רשום|יש)(?: שם| פה| כאן)? (.+?) במקום (.+)$/u
function replacement(text:string,known:Known):Wish|undefined{
  // "Delete Dana Levi and write Noa Cohen" is one change.
  const taken=text.match(/^(?:delete|remove|erase|take out|drop|cross out) (.+?),? and (?:write|put|use|insert|add|type) (.+?)(?: instead| there| in (?:its|her|his) place)?$/iu)??text.match(/^(?:תמחק[יו]?|מחק[יו]?|למחוק|תוריד[יו]?|תורידי|תוציא[יו]?|תסיר[יו]?) (?:את )?(.+?) ו(?:תכתוב|תכתב[יו]|כתוב|כתב[יו]|לכתוב|תשים|תשימ[יו]|שים|שימ[יו]|תרשום|תרשמ[יו]) (?:במקום(?: זה)?|במקומ[וה]|שם)? ?(.+?)(?: במקום(?: זה)?| במקומ[וה])?$/u)
  if(taken){
    const wish=pair(taken[1],taken[2],true,known,text)
    if(wish)return wish
  }
  // "Forget Maple, make it Cedar", "שכחי את ה-300 זה צריך להיות 400"
  const forgotten=text.match(/^(?:forget|ignore|scratch|skip|never ?mind) (?:about )?(?:the )?(.+?)[,.;: -]+(?:it's |it is |it should (?:be|say) |should be |make it |use |write |put )(.+)$/iu)??
    text.match(new RegExp('^(?:תשכח[יו]?|שכח[יו]?|תעזוב|תעזבי|עזוב|עזבי|תתעלמי?|להתעלם) (?:את |מ-?)?(.+?),? (?:(?:זה|זו|שם|ה[א-ת]+) )?(?:(?:צריך|צריכה|אמור|אמורה) (?:להיות |להיכתב )|ו?'+hebrewWriting+' )(.+)$','u'))
  if(forgotten){
    const wish=pair(forgotten[1],forgotten[2],true,known,text)
    if(wish)return wish
  }
  if(more.test(text.replace(/"[^"]*"/gu,'""')))return
  text=text.replace(wording,'$1"$2" $3 "$4"').replace(hebrewWordingChange,'$1את "$2" $3"$4"')
  const forms:[RegExp,(m:RegExpMatchArray)=>Cut[]][]=[
    // Everywhere it says Dana, it should say Noa
    [/^(?:wherever|everywhere|each time|every time)(?: that)? (?:it says|it said|it is|it's|there is|you wrote|i wrote) (.+?),? (?:(?:it|that) (?:should|must) (?:be|say|read)|should be|(?:please )?(?:write|put|use)|change (?:it|that) to|replace (?:it|that) with) (.+)$/iu,m=>[[m[1],m[2],true]]],
    [new RegExp('^(?:בכל (?:מקום|פעם)|כל (?:מקום|פעם)|איפה|היכן|במקום) ש(?:כתוב|רשום|מופיע|כתבת|כתבתי)(?: בו| שם)? (.+?),? (?:'+hebrewShould+'|'+hebrewWriting+') ?(.+)$','u'),m=>[[m[1],m[2],true]]],
    // Change it to Noa instead of Dana
    [new RegExp('^'+changing+' (?:it|this|that|the \\p{L}+) (?:to|into) (.+?) (?:instead of|in place of) (.+)$','iu'),m=>[[m[2],m[1],true]]],
    [new RegExp('^'+hebrewChanging+' (?:(?:את )?(?:זה|השם|התאריך|השעה|המספר) )?ל-?(.+?) במקום (.+)$','u'),m=>[[m[2],m[1],'cut']]],
    // Change the date from March 9 to March 10
    [new RegExp('^'+changing+' (?:(?:it|this|that|(?:the|my|her|his|our) (?:[\\p{L}-]+ ){1,4}?)\\s*)?from (.+?) to (.+)$','iu'),m=>[[m[1],m[2],true]]],
    [new RegExp('^'+changing+' (.+?) (?:to|with|by|for|into|->|=>|→) (.+)$','iu'),m=>[[m[1],m[2],true]]],
    [/^instead of (.+?)(?:, | )(?:(?:please )?(?:write|put|use|say) |(?:it|that|there) (?:should|must) (?:be|say|read) |should be |it's |it is )(.+)$/iu,m=>[[m[1],m[2],true]]],
    [/^instead of (.+?), (.+)$/iu,m=>[[m[1],m[2],true]]],
    // "It says Dana instead of Noa" names the mistake first.
    [/^(?:it|there|the \p{L}+|you|i)(?: now)? (?:says?|said|wrote|put|have|has|used|reads?|shows?) (.+?) (?:instead of|in place of) (.+)$/iu,m=>[[m[1],m[2],true]]],
    [/^(.+?) (?:instead of|in place of|rather than) (.+)$/iu,m=>[[m[2],m[1],says(core(m[1].replace(/\S+$/u,'')))&&!/\b(?:is|was|are|were)\b/iu.test(m[1])]]],
    [/^(.+?) ?(?:->|=>|→|-->) ?(.+)$/u,m=>[[m[1],m[2],true]]],
    [/^(?:it says|it said|(?:you|i|we)(?: (?:accidentally|mistakenly|wrongly|just|only))? (?:wrote|have|put|said|typed|used|called (?:her|him|it))|there it says|the \p{L}+ says) (.+?)(?:,? (?:but|and) |, )(?:(?:it|that) (?:should|must) (?:be|say|read) |it's |it is |i meant |(?:his|her|its|the|their) (?:(?:right|correct|real|actual) )?name is (?:actually )?|(?:he|she|it) is (?:called|named) |should be |the (?:right|correct) \p{L}+ is |correct is )(.+)$/iu,m=>[[m[1],m[2],true]]],
    [new RegExp('^(.+?) (?:is|was) (?:wrong|incorrect|not right|not correct|a mistake|a typo|misspelled|spelled wrong)[,.;: -]+(?:and |but )?(?:'+shouldSay+' |it\'s |it is |(?:the )?(?:right|correct)(?: \\p{L}+)? is |should be )?(.+)$','iu'),m=>[[m[1],m[2],true]]],
    [new RegExp('^(?!(?:it|that|this|there) )(.+?) (?:should|must|has to|needs to|ought to|is supposed to) (?:be|say|read)(?: called| spelled| written| changed to| changed into| corrected to| replaced (?:by|with))? (.+)$','iu'),m=>[[m[1],m[2],true]]],
    [/^the (?:wrong|old|incorrect|current) (?:name|number|date|time|price|amount|day|phone(?: number)?|e-?mail(?: address)?|address|word|one) is (.+?),? (?:and |but )?(?:(?:it|that) (?:should|must) (?:be|say|read) |(?:the )?(?:right|correct|new) one is |it's |it is |should be )(.+)$/iu,m=>[[m[1],m[2],true]]],
    [new RegExp('^ה?(?:שם|מספר|תאריך|שעה|מחיר|סכום|יום|טלפון|מייל|כתובת) ה?(?:לא נכון|לא נכונה|שגויה?|ישנה?|קודמת?) (?:הוא |היא |זה )?(.+?),? (?:ו|אבל )?(?:'+hebrewShould+' |ה?(?:נכון|נכונה|חדש|חדשה)(?: הוא| היא)? |זה |התכוונתי ל-?)(.+)$','u'),m=>[[m[1],m[2],true]]],
    // תחליף את דנה לוי בנועה כהן
    [new RegExp('^'+hebrewChanging+' (?:את ה?\\p{L}+(?: \\p{L}+)? )?מ-?(.+ ל.+)$','u'),m=>fromWord(m[0],m[1].split(' ')[0],known)?cuts(m[1],/ (?=ל-?\S)/gu,/^ל-?/u,known):[]],
    [new RegExp('^'+hebrewChanging+' (?:(?:את )?השם )?ל([א-ת\'"]{2,}(?: [א-ת\'"]{2,})?) ל-?([א-ת\'"]{2,}(?: [א-ת\'"]{2,})?)$','u'),m=>known(m[1])&&!familyName('ל'+m[2].split(' ')[0])?[[m[1],m[2],'cut']]:[]],
    [new RegExp('^'+hebrewChanging+' (?:את )?(.+)$','u'),m=>cuts(m[1],/ (?=(?:[לב]-?\S|אל |עם ))/gu,/^(?:[לב]-?|אל |עם )/u,known)],
    [new RegExp('^במקום (.+)$','u'),m=>cuts(m[1],new RegExp('(?:, | )(?:(?:'+hebrewWriting+'|'+hebrewShould+'|שיהיה(?: כתוב)?|זה|הנכון הוא) )?','gu'))],
    // "כתבת דנה במקום נועה" names the mistake first. "כתוב נועה במקום דנה" can be a request as well.
    [/^(?:(?:נראה(?: לי)?|אני רואה|שמתי לב|ראיתי) ש)?(?:כתבתם?|רשמתם?|שמתם?|כתבתי|רשמתי|שמתי|(?:כתוב|רשום|יש)(?: (?:שם|פה|כאן))? בטעות)(?: בטעות)?(?: שם| פה| כאן)? (.+?) במקום (.+)$/u,m=>[[m[1],m[2],true]]],
    [unclearOrder,m=>[[m[1],m[2],true],[m[2],m[1],true]]],
    [/^(.+?) במקום (.+)$/u,m=>[[m[2],m[1],true]]],
    [new RegExp('^(?:כתבת|רשמת|כתבתי|אמרתי|כתוב|רשום|יש)(?: בטעות)?(?: שם| פה| כאן)? (.+?),? (?:אבל |ו)?(?:'+hebrewShould+'|התכוונתי ל?|הנכון הוא|זה צריך להיות|זה |זו |זאת |הוא |היא |קוראים (?:לה|לו) ) ?(.+)$','u'),m=>[[m[1],m[2],true]]],
    [new RegExp('^(.+?) (?:זה |זו |זאת |הוא |היא )?(?:לא נכון|לא נכונה|טעות|שגויה?|לא מדויקת?|לא מעודכן|לא מעודכנת)[,.;: -]+(?:'+hebrewShould+' |הנכון(?: הוא)? |הנכונה(?: היא)? |זה |אמור להיות |התכוונתי ל)?(.+)$','u'),m=>[[m[1],m[2],true]]],
    [new RegExp('^(?!(?:זה|שם|זו) )(.+?) '+hebrewShould.replace('(?:(?:זה|שם|זו) )?','')+'(?: |(?<=ל)|(?<=ל-))(.+)$','u'),m=>[[m[1].replace(/^(?:ה\p{L}+ )?(?:בטעות|כרגע|עכשיו) (?:(?:הוא|היא|כתוב|רשום) )?/u,''),m[2],true]]],
  ]
  for(const [form,read] of forms){
    const match=text.match(form)
    if(!match)continue
    const found=read(match).map(([was,now,explicit])=>({wish:pair(was,now,explicit,known,text),was})).filter(item=>item.wish)
    // Of several ways to divide a Hebrew sentence, the one with the most old words that stand in the document is right.
    const [best,next]=found.sort((a,b)=>standing(b.wish!,known)-standing(a.wish!,known)||(standing(a.wish!,known)?b.was.length-a.was.length:0))
    // With both names in the text, nobody can tell which of the two should go.
    if(form===unclearOrder&&next&&standing(best.wish!,known)===standing(next.wish!,known)){
      if('sure' in best.wish!)return {...best.wish,sure:false} as Wish
      return
    }
    if(best)return best.wish
  }
  return denial(text,known)
}
/** 2 when the old words stand in the document, 1 when only the first name does. */
function standing(wish:Wish,known:Known){
  if(wish.kind==='phrase')return known(wish.was)?2:0
  return wish.kind!=='person'||known(wish.old)?2:known([...wish.was.given,...wish.was.family][0])?1:0
}

// "X, not Y" and "not Y but X"
const no='(?:not|no longer|(?:כבר )?לא)'
const onlyNot=/^(?:(?:it|that|this|[\p{L} -]{2,34}?)(?:'s| is| was)?) ?(?:not|isn't|wasn't)(?: (?:on|at|in|for|by|from))? ([^,;]+)$|^(?:(?:זה|זו|זאת|[א-ת]{2,}(?: ה?[א-ת]+){0,2})(?: (?:הוא|היא|זה))?) לא ([^,;]+)$/iu
const onlyDenied=new RegExp("^(?:(?:it|that|this|she|he)(?:'s| is| was)?|(?:the|her|his|my|our) (?:[\\p{L}'-]+ ){0,2}(?:sur)?name(?:'s| is| was)?) ?(?:not|isn't|wasn't)(?: (?:called|named))? ((?:\\p{L}{1,4}\\. ?)?[^,;.]+)$|^(?:(?:זה|זו|זאת|הוא|היא|השם(?: של[א-ת]*(?: ה?[א-ת]+)?)?|שמ[הו])(?: (?:הוא|היא|זה))?|ל[א-ת]+) לא (?:קוראים (?:לה |לו )?|נקראת? )?([^,;.]+)$|^לא קוראים (?:לה|לו) ([^,;.]+)$",'iu')
function denial(text:string,known:Known):Wish|undefined{
  // He said "not Dana": the words between quotation marks are no correction.
  if(text.split('"').some((part,i)=>i%2===1&&/(?<!\p{L})(?:not|instead of|לא|במקום)(?!\p{L})/iu.test(part)))return
  // "Ms. Dunn is the teacher, not Ms. Donovan": the teacher is no new name.
  const role=text.match(/^(.+?) (?:is|was) (?:actually |really )?(?:the|our|my|her|his|their) ([\p{L}-]+(?: [\p{L}-]+){0,2}),? (?:and )?not (.+)$/iu)??text.match(/^(.+?) (?:הוא|היא|זה|זו|זאת) (?:בעצם )?ה([א-ת]+)(?: של(?:י|נו|ה|ו|הם))?,? ו?לא (.+)$/u)
  if(role&&isPerson(wordsIn(core(role[1])))&&isPerson(wordsIn(core(role[3])))){
    if(known(core(role[1])))return
    // "Dr. Cohen is the oldest, not Tom Levi." is news. The document has to say that the other one is the teacher.
    // In "Dear Dana," and "the owner will call you" below it, Dana is not the owner.
    const wish=pair(role[3],role[1],true,known,text),who=core(role[3]),noun=role[2],greeted=['Dear ','Hi ','Hello ','Hey ','שלום ','היי ','לכבוד '].some(word=>known(word+who)),same=[noun+' '+who,noun+', '+who,noun+' is '+who,noun+' היא '+who,noun+' הוא '+who,...['','the ','our ','my ','your ','is the ','is our ','is my ','ה','היא ה','הוא ה'].flatMap(small=>[who+' '+small+noun,...(greeted?[]:[who+', '+small+noun])]),'to the '+noun,'to my '+noun,'to our '+noun,'to your '+noun,'ל'+noun].some(phrase=>known(phrase))||
      // A letter to Ms. Donovan about school need not say that she is the teacher.
      jobs.test(noun)&&!known(noun)&&(!!personOf(who)?.title||greeted||fold(wordsIn(who).at(-1)!)===fold(wordsIn(core(role[1])).at(-1)!))
    return wish&&'sure' in wish&&!same?{...wish,sure:false} as Wish:wish
  }
  // "It's not June 21" and "זה לא ב-19:30" do not say the right value.
  const without=text.match(onlyNot)?.slice(1).find(Boolean),value=without?valuesIn(without):[]
  if(value.length===1&&valuesIn(text).length===1&&nothingElse(without!,value)&&value[0].type in {date:1,time:1,day:1,money:1,percent:1,phone:1,email:1}&&known(value[0].text))return {kind:'open',what:value[0].type as (Wish&{kind:'open'})['what'],he:hebrewText(text)}
  // "The teacher's name is not Donovan" does not say the right name.
  const denied=text.match(onlyDenied)?.slice(1).find(Boolean)
  if(denied&&isPerson(wordsIn(core(denied)))&&known(core(denied)))return {kind:'open',what:'name',he:hebrewText(text)}
  for(const cut of text.matchAll(new RegExp('(?:^|[,;]?\\s+(?:-+\\s*)?)(?:(?:and|but|definitely|certainly|of course) )*(?:\\p{L}+n\'t|(?<![\\p{L}])ו?'+no+')\\s+','giu'))){
    const left=text.slice(0,cut.index).trim(),right=text.slice(cut.index+cut[0].length).trim()
    if(!right)continue
    // "It isn't" leaves the verb behind.
    if(left&&(/^[,;]/u.test(cut[0])||!/^(?:it|this|that|he|she|the \p{L}+|זה|זאת|זו|הוא|היא)(?:'s| is| was)?$/iu.test(left))){
      const wish=pair(right,left,false,known,text)
      // "המכתב הזה לא בשביל דנה" has no word for "is", so "X לא Y" can also say that X is not Y.
      const said=wish&&'now' in wish?wish.kind==='person'?[...wish.now.given,...wish.now.family]:wordsIn(String(wish.now)):[]
      if(wish&&(wish.kind==='phrase'||wish.kind==='person')&&hebrewText(right)&&/^\s+לא\s+$/u.test(cut[0])&&!(wish.kind==='person'&&(wish.now.title||isPerson(said)))&&!(wish.kind==='phrase'&&(wish.quoted||addressLike(wish.was))))return
      if(wish)return wish
    }
    if(left&&!/^(?:it|this|that|he|she|the \p{L}+|her \p{L}+|his \p{L}+|my \p{L}+|(?:the|her|his|my|our|their) (?:[\p{L}'-]+ ){1,2}(?:sur)?name|זה|זאת|זו|הוא|היא|ה\p{L}+(?: ש\p{L}+)?)(?:'s| is| was| should be| הוא| היא)?(?: (?:for|about|to|from|by|with|on|at|in|called|named))?$/iu.test(left))continue
    // The full stop of "Mr." ends nothing.
    for(const turn of right.matchAll(/(?:,? but(?: rather)? |,? ?אלא |[,;]\s*|(?<!(?:^|\P{L})(?:mr|mrs|ms|mx|dr|prof|st|adv|rev|eng|capt|maj|sgt|lt|col|gen|atty|\p{L}))\.\s*|\s-+\s*)/giu)){
      const was=right.slice(0,turn.index),now=right.slice(turn.index+turn[0].length)
      if(!was||!now)continue
      // "Her name isn't Donovan but Dunn", "לא קוראים לה דורון אלא דגן"
      const called=/name$/iu.test(left)||/^(?:קוראים (?:לה|לו)|נקראת?) /u.test(was)
      const wish=called?pair(was.replace(/^(?:קוראים (?:לה|לו)|נקראת?) /u,''),now,true,known,text):pair(was,/^(?:it|this|that|he|she|the|her|his|its|זה|זאת|זו|הוא|היא|ה|קוראים|השם)/iu.test(now)||!left?now:left+' '+now,false,known,text)
      // "זה לא סמי אשם, זה מר חדאד": the word behind the name says something about him.
      const more=wordsIn(core(was)),last=more.at(-1)!,loose=hebrewText(was)&&more.length>1&&!familyName(last)&&!firstName(last)&&!surname.test(last)&&!known(core(was))
      if(wish)return loose&&'sure' in wish?{...wish,sure:false} as Wish:wish
    }
  }
}

const what:[Fact,RegExp][]=[
  ['email',/(?<!\p{L})(?:e-?mails?|mail|ה?אי?מייל|ה?דוא"ל|ה?מייל)(?!\p{L})/iu],
  ['phone',/(?<!\p{L})(?:(?:cell|mobile|tele)?phone|telephone|cell|mobile|whatsapp|number|(?:ה|ב|ל)?(?:טלפון|נייד|פלאפון|סלולרי|מספר|ווא?טסאפ))(?!\p{L})/iu],
]
const factWords=new RegExp('^(?:[\\s,.;:()\'"=-]|(?<![\\p{L}])(?:my|our|the|a|an|new|old|right|correct|actual|current|updated|real|wrong|incorrect|outdated|phone|telephone|cellphone|cell|mobile|numbers?|e-?mail|mail|address|whatsapp|is|was|are|it|it\'s|its|that|that\'s|one|changed|has|have|had|been|now|to|should|must|be|i|i\'ve|we|we\'ve|got|just|please|use|put|write|call|reach|contact|text|me|us|at|on|under|via|you|can|they|people|and|but|longer|valid|anymore|no|by|of|with|for|here|this|actually|change|update|correct|replace|set|from|switched|there|written|listed|shown|in|letter|document|text|which|'+
  'not(?= (?:right|correct|valid|up))|up|date|ה?טלפון|ה?נייד|ה?פלאפון|ה?סלולרי|ה?מספר|ה?מייל|ה?אי?מייל|ה?דוא"ל|ה?כתובת|החדשה?|חדשה?|ה?נכון|ה?נכונה|ה?מעודכן|ה?מעודכנת|הנוכחית?|הישן|הישנה|שכתוב|שכתובה|שרשום|שרשומה|שמופיע|שמופיעה|שם|כאן|פה|במסמך|במכתב|בהודעה|בטקסט|בהזמנה|שלי|שלנו|הוא|היא|יהיה|תהיה|שיהיה|שתהיה|זה|זו|זאת|(?:כבר )?לא(?= (?:נכון|נכונה|מעודכן|מעודכנת|עדכני|מדויק|רלוונטי|בתוקף))|עדכנית?|מדויקת?|רלוונטית?|בתוקף|השתנה|השתנתה|שונה|שונתה|החלפתי|החלפנו|שיניתי|הוחלף|התחלף|ל|ב|ל-|ב-|יש|לי|לנו|עכשיו|מעכשיו|כרגע|היום|את|תשנה|תשני|תעדכן|תעדכני|תחליף|תחליפי|שנה|עדכן|תתקן|תתקני|לתקן|לעדכן|לשנות|אפשר|להשיג|אותי|אותנו|להתקשר|אליי|אלי|אלינו|תתקשרו|שגויה?|טעות|צריכה?|צריך|אמורה?|להיות|בעצם|תכתוב|תכתבי|תשים|תשימי|שים|תרשום|כתוב|ו)(?![\\p{L}]))*$','iu')
const mineWords=/(?<!\p{L})(?:my|our|me|us|i|i've|we|we've|שלי|שלנו|אותי|אותנו|אליי|אלי|אלינו|לי|לנו|החלפתי|שיניתי)(?!\p{L})/iu
/** "My new phone is 0507654321." The old number is not named. */
function contact(text:string):Wish|undefined{
  const found=valuesIn(text),he=hebrewText(text)
  const value=found.length===1&&(found[0].type==='phone'||found[0].type==='email')?found[0]:
    // Seven digits without a separator are a phone number when the words say so.
    found.length===1&&found[0].type==='number'&&/^\d{7,12}$/u.test(found[0].text)&&what[1][1].test(text)?{...found[0],type:'phone' as const}:undefined
  if(!value)return
  const before=text.slice(0,value.start),after=text.slice(value.end),around=before+' '+after
  if(!factWords.test(around)||!(what.some(([kind,words])=>kind===value.type&&words.test(around))||/(?<!\p{L})(?:(?:reach|call|contact|text|write to) (?:me|us)|להשיג אותי|להשיג אותנו|להתקשר אליי?|להתקשר אלינו|תתקשרו אליי?)(?!\p{L})/iu.test(before)||/(?<!\p{L})(?:one|address|right|correct|new|כתובת|הכתובת|ה?נכון|ה?נכונה|ה?חדשה?)(?!\p{L})/iu.test(around)))return
  // "The number 555-0142 is wrong." and "My old number was …" do not say the new one.
  if(/wrong|incorrect|old|outdated|(?<!\p{L})not(?!\p{L})|longer|שגוי|ישן|ישנה|לא /iu.test(after)||/(?<!\p{L})(?:old|הישן|הישנה)(?!\p{L})/iu.test(before)&&!/new|now|changed|right|correct|חדש|עכשיו|השתנ|נכון/iu.test(around))return
  return {kind:'fact',what:value.type as Fact,now:value.text,mine:mineWords.test(around),topic:'',he}
}

const changed='(?:should be|must be|has to be|needs to be|(?:has |have |was |is |got )?(?:been )?(?:changed|moved|postponed|rescheduled|shifted|brought forward) to|is now|are now|now is)'
const hebrewChanged='(?:'+hebrewShould+'|השתנ(?:ה|תה)|עבר(?:ה)?|נדח(?:ה|תה)|הוקדמ?ה?|זזה?|שונ(?:ה|תה)|הוזזה?)'
/** "The date changed to March 12." and "Change the rent to $1,250." name the thing and not its old value. */
function changedFact(text:string):Wish|undefined{
  const he=hebrewText(text)
  const forms:RegExp[]=[
    new RegExp('^(?:'+changing+'|move|set|postpone|shift) (?:the |my |our |her |his )?([\\p{L}][\\p{L} -]{2,40}?) (?:to|for) (.+)$','iu'),
    new RegExp('^(?:the|my|our|her|his) ([\\p{L}][\\p{L} -]{2,40}?) '+changed+' (.+)$','iu'),
    /^(?:the|my|our|her|his) (?:new|right|correct|actual|real) ([\p{L}][\p{L} -]{2,40}?) (?:is|are) (.+)$/iu,
    /^(?:the|my|our|her|his) ([\p{L}][\p{L} -]{2,40}?) (?:is|was|are) (?:wrong|incorrect|not right|not correct)[,.;: -]+(?:it's |it is |it should be |the (?:right|correct) (?:one|\p{L}+) is |should be )?(.+)$/iu,
    new RegExp('^(?:'+hebrewChanging+'|תזיז|תזיזי|להזיז|תדחה|תדחי|לדחות|תעביר|תעבירי|להעביר) (?:את )?((?:[א-ת]{2,} )?ה[א-ת][א-ת "\']{1,40}?) ל-?(.+)$','u'),
    new RegExp('^((?:[א-ת]{2,} )?ה[א-ת][א-ת "\']{1,40}?) '+hebrewChanged+' (?:ל-?|ב-?)?(.+)$','u'),
    /^((?:[א-ת]{2,} )?ה[א-ת][א-ת "']{1,40}?) (?:החדשה?|הנכון|הנכונה) (?:הוא |היא )?(?:ב-?)?(.+)$/u,
    /^((?:[א-ת]{2,} )?ה[א-ת][א-ת "']{1,40}?) (?:לא נכון|לא נכונה|שגויה?|לא מדויקת?)[,.;: -]+(?:הנכון(?: הוא)? |הנכונה(?: היא)? |זה |צריך להיות |צריכה להיות )?(.+)$/u,
  ]
  for(const form of forms){
    const match=text.match(form)
    if(!match)continue
    const topic=match[1].trim(),said=core(match[2])
    if(/(?<!\p{L})(?:names?|השם|שם)(?!\p{L})/iu.test(topic)){
      const words=newName(wordsIn(said)),name=isPerson(words)||capitals(words)&&!hebrewText(said)&&words.length<=3?personOf(words.join(' ')):undefined
      if(name&&!/(?:file|company|street|school|document|קובץ|חברה|רחוב|מסמך)/iu.test(topic))return {kind:'new',what:'name',now:words.join(' '),sure:true,named:true,mine:false,topic:[],...(/^my |^(?:change|update|correct|fix) my /iu.test(text)||/שלי/u.test(topic)?{place:'signature' as const}:/^(?:her|his) |(?<!\p{L})(?:her|his|child|girl|boy|הילדה?|שלה|שלו)(?!\p{L})/iu.test(text)?{her:true as const}:{}),...(/(?<!\p{L})(?:wrong|incorrect|not right|not correct|fix|correct|לא נכון|שגוי|תתקן|תתקני|תקן|לתקן)(?!\p{L})/iu.test(text)?{verb:'fix' as const}:{}),he}
      continue
    }
    if(/(?<!\p{L})(?:address|ה?כתובת)(?!\p{L})/iu.test(topic)&&addressLike(said)&&onlyAddress(said))return {kind:'fact',what:'address',now:said,mine:/^my |שלי/iu.test(text),topic,he}
    const values=valuesIn(said),day=hebrewDay(said)
    const value=values.length===1&&nothingElse(said,values)?values[0]:day?{type:'day' as ValueType,text:day.text}:undefined
    if(value&&['date','time','day','month','money','percent','number'].includes(value.type)&&!lengths.test(value.type==='number'?(value as Value).unit??'':''))return {kind:'fact',what:value.type as Fact,now:value.type==='day'&&he?'יום '+value.text:value.text,mine:false,topic,he}
  }
}
/** "הכתובת של דנה היא רחוב הגן 12" and "the address is still 12 Oak Street" have more in front of the street than its name. */
function onlyAddress(text:string){
  const words=wordsIn(text),number=words.findIndex(word=>/\d/u.test(word)),front=words.slice(0,Math.max(0,number)).map(fold)
  return !front.some((word,i)=>light.has(word)||i>0&&roadWord.test(word))&&(hebrewText(text)||!/\p{Lu}/u.test(text)||front.every((word,i)=>/^\p{Lu}/u.test(words[i])||/^(?:flat|apartment|apt\.?|unit|suite|floor|house|building|room|no\.?|number|of|the|de|la|van)$/u.test(word)))
}
/** "My address is 12 Oak Street" */
function newAddress(text:string):Wish|undefined{
  const said=text.match(/^(?:(?:my|our|the)(?: new| right| correct| current)? (?:home |postal )?address (?:is|has changed to|changed to|is now)|(?:i|we) (?:live|now live) at|ה?כתובת(?: החדשה| הנכונה)?(?: שלי| שלנו)?(?: החדשה| הנכונה)?(?: היא| השתנתה ל-?)?) (.+)$/iu)
  const now=said&&core(said[1])
  if(now&&addressLike(now)&&onlyAddress(now))return {kind:'fact',what:'address',now,mine:mineWords.test(text.slice(0,text.length-now.length)),topic:'',he:hebrewText(text)}
}

const role='([\\p{L}][\\p{L}-]{2,20}(?: [\\p{L}-]{3,20})?)',whose='(?:the|my|our|her|his|their) ',nameIs='(?: (?:is|should be|must be|has to be|needs to be|is now)(?: (?:actually|really|now|called|spelled))*|:)'
const ownedName=[
  new RegExp('^(?:'+changing+' )?(?:'+whose+')?'+role+"'s? (?:(?:right|correct|real|new|actual|full) )?(?:(?:first|last|family) |sur)?name(?:"+nameIs+'| to| into) (.+)$','iu'),
  new RegExp('^(?:'+changing+' )?the name of '+whose+role+'(?:'+nameIs+'| to| into) (.+)$','iu'),
  new RegExp('^'+whose+role+' (?:is|was|should be) (?:actually )?(?:called|named) (.+)$','iu'),
  new RegExp('^(?:'+changing+' )?'+whose+role+' name(?:'+nameIs+'| to| into) (.+)$','iu'),
  new RegExp('^'+hebrewChanging+' (?:את )?(?:ה?שם(?: ה?נכון| ה?משפחה| ה?פרטי)? של|שמ[הו] של|שם(?: ה?משפחה)?) ה([א-ת]{2,15})(?: של(?:י|נו|ה|ו|הם))? ל-?(.+)$','u'),
  /^(?:השם(?: ה?נכון| ה?משפחה| ה?פרטי)? של|שמ[הו] של|שם(?: של| ה?משפחה של)?) ה([א-ת]{2,15})(?: של(?:י|נו|ה|ו|הם))? (?:(?:הוא|היא|זה|צריך להיות|אמור להיות|בעצם) )*(.+)$/u,
  /^ה([א-ת]{2,15})(?: של(?:י|נו|ה|ו|הם))? (?:(?:בעצם|דווקא) )?(?:נקרא|נקראת) (.+)$/u,
  /^(?:קוראים ל([א-ת]{2,15})(?: של(?:י|נו|ה|ו|הם))?|ל([א-ת]{2,15})(?: של(?:י|נו|ה|ו|הם))? קוראים) (?:(?:בעצם|דווקא) )?(.+)$/u,
]
const noRole=/^(?:.* )?(?:first|last|full|family|whole|given|middle|new|old|right|wrong|correct|current|file|company|business|street|school|document|letter|signature|sender|signer|kindergarten|shop|store|city|town|project|product|event|bank|hotel|restaurant|email|user|domain|person|קובץ|חברה|עסק|רחוב|בית|מסמך|מכתב|חתימה|משפחה|פרטי|מלא|נכון|חדש|ישן|עיר|פרויקט|מוצר|אירוע|בנק|מסעדה|מלון|גן|שולח|שולחת|זה|זאת|זו|הם|הן|נו|כם|כן|מה|מי)$/iu
/** "The cat's name is Simba.", "שם החתן הוא סמי אוחנה": the word says whose name is meant. */
function owned(text:string,known:Known):Wish|undefined{
  const he=hebrewText(text)
  for(const form of ownedName){
    const match=text.match(form)
    if(!match)continue
    const found=match.slice(1).filter(Boolean),who=found[0].toLowerCase(),said=core(found[1]??'').replace(/^"(.+)"$/u,'$1'),words=wordsIn(said)
    const part=/(?<!\p{L})(?:last |family |sur)name(?!\p{L})|שם ה?משפחה/iu.test(text)?'last' as const:/(?<!\p{L})first name(?!\p{L})|שם ה?פרטי/iu.test(text)?'first' as const:undefined
    // "Change Samuel's name to Daniel"
    // "הבן נקרא רועי" and "לבן שלי קוראים רועי" are about the son and not about somebody called בן.
    const word=he&&(new RegExp('(?<![א-ת])ה'+who+'(?![א-ת])','u').test(text)||new RegExp('ל'+who+' של(?:י|נו|ה|ו|הם) ','u').test(text))
    if(!word&&firstName(who)&&(he||/^\p{Lu}/u.test(found[0]))){
      const wish=words.length<4?pair(found[0],said,true,known,text):undefined
      return wish?.kind==='person'?{...wish,called:true,...(part==='last'?{last:true as const}:{})}:undefined
    }
    // "קוראים לעורך הדין דנה כהן": the name does not begin with "הדין".
    if(he&&words.length>1&&/^ה/u.test(words[0])&&!firstName(words[0])&&!isTitle(words[0]))return
    // No list knows Samia, but she stands in the letter. Nobody else gets the new name. "Cat's name is Simba" is about "our cat".
    if(!he&&!text.toLowerCase().match(new RegExp('(?:^| )'+whose+who.replace(/[^\p{L} ]/gu,'.'),'u'))&&!noRole.test(who)&&!['the','my','our','your','her','his','their'].some(word=>known(word+' '+who))&&(/^\p{Lu}/u.test(found[0])?known(found[0]):known(found[0])==='name')){
      const was=personOf(found[0]),now=words.length<4&&onlyName(words)?personOf(words.join(' ')):undefined
      return was&&now?{kind:'person',was,now:tidyName(now),old:found[0],sure:true,called:true,...(part==='last'?{last:true as const}:{}),lead:'',he}:undefined
    }
    if(!words.length||words.length>3||noRole.test(who)||light.has(who)||words.some(word=>/\d/u.test(word)||!/^\p{L}[\p{L}.'"-]*$/u.test(word)||light.has(fold(word)))||!onlyName(words)||!he&&!capitals(words)&&!isPerson(words)&&(words.length>1||vague.test(said)))return
    // "Change the cat name to simba": without a capital letter the answer asks.
    const sure=he||capitals(words)||isPerson(words)
    return {kind:'new',what:'name',now:he?words.join(' '):fullName(tidyName(personOf(said)??{title:'',given:words,family:[]})),sure,named:true,mine:false,topic:[],...(words.length===1&&part?{part}:{}),role:who,her:true,...(/^(?:my|our) |(?<![א-ת])של(?:י|נו)(?![א-ת])/iu.test(text)?{ours:true as const}:{}),...(new RegExp('^(?:'+changing+'|'+hebrewChanging+') ','iu').test(text)?{change:true as const}:{told:true as const}),he}
  }
}
/** "noa cohen", "update the deadline to December 29", "the rent is 4200" */
function fresh(text:string):Wish|undefined{
  const place=addressValue(text)
  if(place)return {kind:'fact',what:'address',now:place.now,mine:place.mine,topic:'',...(place.sure?{}:{unsure:true as const}),he:hebrewText(text)}
  const street=streetValue(text)
  if(street)return {kind:'fact',what:'address',now:street.now,mine:false,topic:'',street:true,...(street.sure?{}:{unsure:true as const}),...(street.hidden?{hidden:true as const}:{}),he:hebrewText(text)}
  const found=newValue(text),missing=found?undefined:unnamedValue(text)
  return found?{kind:'new',...found,he:hebrewText(text)}:missing&&{kind:'open',...missing,...(/(?<!\p{L})my(?!\p{L})|שלי|(?<!\p{L})שמי/iu.test(text)?{mine:true as const}:{}),he:hebrewText(text)}
}

/** "My phone is not 0507654321" names the wrong value, and "the date was March 5" may do so. */
function doubted({text,denied}:{text:string,denied?:true},known:Known):Wish|undefined{
  const wish=signature(text)??contact(text)??newAddress(text)??owned(text,known)??fresh(text)??changedFact(text)
  if(!wish||wish.kind==='person')return
  if(denied)return wish.kind==='sign'?{kind:'open',what:'name',mine:true,was:wish.name,says:true,he:wish.he}:
    wish.kind==='fact'&&wish.what!=='month'?{kind:'open',what:wish.what,was:wish.now,says:true,...(wish.mine?{mine:true as const}:{}),he:wish.he}:
    wish.kind==='new'?{kind:'open',what:wish.what,was:wish.now,says:true,...(wish.mine?{mine:true as const}:{}),he:wish.he}:wish.kind==='open'?wish:undefined
  return wish.kind==='sign'||wish.kind==='fact'?{...wish,unsure:true}:wish.kind==='new'?{...wish,sure:false}:wish.kind==='open'?wish:undefined
}

const bottom='(?:there|(?:at|on) the (?:bottom|end)(?: of (?:it|the \\p{L}+))?|(?:under(?:neath)?|below|after) "?(?:(?:the )?(?:best|kind|kindest|warm|warmest|many) (?:wishes|regards|thanks)|regards|sincerely|yours|thank you|farewell|greeting)"?|below(?: it)?|under(?:neath)?(?: (?:it|the \\p{L}+))?|in the signature|as (?:the|my) signature|as the sender)'
// "there" and "שם", which is also "name", do not say that the end is meant.
const atEnd=bottom.replace('there|',''),hebrewEnd='(?:למטה|בסוף(?: ה\\p{L}+)?|מתחת(?: ל\\p{L}+)?|בחתימה|כחתימה|בתחתית)'
const hebrewBottom='(?:למטה|בסוף(?: ה\\p{L}+)?|מתחת(?: ל\\p{L}+)?|בחתימה|כחתימה|בתחתית|שם|לשם|פה)'
/** "My name is Noa Levi." after a letter. The name belongs under it. */
/** "שם המשפחה שלי הוא בן דוד", "My last name is van Dyk": a family name of several words */
const ownSurname=/^ו?(?:שם ה?משפחה שלי|שם משפחתי)(?: (?:הוא|זה|צריך להיות|אמור להיות))*:? ((?:בן|בר|בת|אבו|אבן)[ -][א-ת][א-ת'"-]+|בר)$/u,ownSurnameEnglish=/^my (?:last name|family name|surname)(?: is|'s| should be|:) ((?:(?:de|da|di|del|della|van|von|der|den|la|le|el|al|bin|ben|ibn|abu|dos|du|ter|ten|san|st\.?)[ -])*\p{Lu}[\p{L}'-]+)$/iu
function signature(text:string):Wish|undefined{
  // "The letter is from me to Noa Cohen" names the reader.
  if(/(?<!\p{L})from me,? (?:to|for)(?!\p{L})|(?<![א-ת])ממני,? (?:(?:אל|בשביל|עבור)(?![א-ת])|ל-?[א-ת])/iu.test(text))return
  const he=hebrewText(text),surname=(text.match(ownSurname)??text.match(ownSurnameEnglish))?.[1]
  if(surname&&(he||/\p{Lu}[\p{L}'-]+$/u.test(surname)))return {kind:'sign',name:surname,part:'last',he}
  // "Noa Levi is my name", "זה מנועה לוי"
  text=text.replace(/^([\p{L}][\p{L}.' -]{1,40}?) (?:is my (?:full |real )?name|(?:זה |הוא )?השם שלי)$/iu,(whole,name:string)=>/(?<!\p{L})(?:what|this|that|it|not|מה|זה|לא|איפה)(?!\p{L})/iu.test(name)?whole:(he?'שמי ':'my name is ')+name)
    .replace(/^(?:זה|זאת|ה(?:מכתב|מסמך|הודעה|הזמנה|מייל|הצעה|חשבונית))(?: הוא| היא)? (?:מאת |ממני,? |(מ[א-ת]{2,})(?= [א-ת]))/u,(whole:string,from:string|undefined,at:number,all:string)=>{
      if(!from)return 'מאת '
      // "המכתב מיועד לנועה כהן" names the reader. Behind "מ" there has to be a name.
      const who=from.slice(1),rest=wordsIn(all.slice(at+whole.length)),next=rest[0]??''
      return firstName(from)||isTitle(from)||/^[לב]/u.test(next)&&!familyName(next)||!firstName(who)&&!isTitle(who)&&(rest.length!==1||!familyName(next)||ordinaryWord(from))?whole:'מאת '+who
    })
  const said=text.replace(new RegExp('(?:,| and|;|\\s-+)? (?:please )?(?:(?:put|write|add|sign) (?:it|that|this|my name|the \\p{L}+|with (?:it|that)) )?'+bottom+'$','iu'),'')
    .replace(new RegExp('(?:,|;|\\s-+)? ו?(?:(?:תכתוב|תכתבי|כתוב|תוסיף|תוסיפי|הוסף|תשים|תשימי|שים|תרשום) )?(?:(?:את )?(?:זה|השם|השם שלי|אותו) )?'+hebrewBottom+'$','u'),'')
  const mine=said.match(new RegExp('^(?:my (?:full |real |own )?name(?:\'s| is| should be|:)|sign(?: it| this| the \\p{L}+)?(?: with| as| by| off as| off with)?(?: (?:my|the) name)?[,:]?|signed(?: by)?[,:]?|(?:put|write|add|insert|use) my name(?: '+bottom+')?[,:]?|(?:put|write|add) '+atEnd+'[,:]?|'+
    '(?:(?:the|my) )?(?:signature|sender|name (?:at the bottom|at the end|under(?:neath)? it|below|in the signature))(?: is| should be| should say| must be|:)|(?:it|this|the \\p{L}+)(?:\'s| is| comes) from(?: me,?)?|קוראים לי|השם שלי(?: הוא)?|שמי(?: הוא)?|(?:תחתום|תחתמי|חתום|חתמי|לחתום)(?: (?:את )?(?:זה|המכתב|המסמך)| על (?:זה|המכתב|המסמך))?(?: בשם| בשמי| עם השם| בתור| ב)?[,:]?|'+
    '(?:תכתוב|תכתבי|תוסיף|תוסיפי|הוסף|תשים|תשימי|שים|שימי|לכתוב|להוסיף) (?:(?:את )?(?:השם שלי|שמי) '+hebrewBottom+'|(?:(?:את )?השם )?'+hebrewEnd+'(?: את השם(?: שלי)?)?)[,:]?|(?:תכתוב|תוסיף|תוסיפי|תכתבי|תשים|תשימי) את השם שלי[,:]?|(?:החתימה|השולח|השולחת)(?: היא| הוא| צריכה להיות)?:?|מאת:?) (.+)$','iu'))
  const me=mine?undefined:said.match(/^(?:i am|i'm|im|this is|אני) (.+)$/iu)
  const given=(mine?.[1]??me?.[1]??'').replace(/ (?:instead|במקום)$/iu,''),name=core(given).replace(/^"(.+)"$/u,'$1')
  let words=wordsIn(name)
  // "This is for Noa Cohen" and "I am with Noa" do not say who signs.
  if(me&&/^(?:(?:is|it's|now|actually|really|זה|זו|זאת|בעצם|עכשיו|כרגע) )*(?:for|to|at|on|in|from|about|with|of|בשביל|עבור|על|אל|עם|של|את|אצל|לגבי|אודות)\s/iu.test(given.trim()))return
  // "An Nguyen" and "Price Cohen" are whole names. "It is Maya and not Dana" is about two.
  if(/\p{Lu}/u.test(given.replace(name,''))||/(?<!\p{L})(?:not|instead|ו?לא|במקום)(?!\p{L})/iu.test(name))return
  if(!words.length||words.length>4||words.some(word=>/\d/u.test(word)||!/^\p{L}[\p{L}.'"-]*$/u.test(word)||light.has(fold(word)))||!onlyName(words))return
  const first=firstName(words[isTitle(words[0])&&words.length>1?1:0]),titled=isTitle(words[0])&&words.length>1
  if(hebrewText(name)){
    // "אני נועה לוי" introduces somebody, "אני עייפה" does not.
    if(me&&!(first==='name'||first==='word'&&words.length===2&&familyName(words[1])||titled)||me&&words.length===2&&!familyName(words[1])&&!titled&&/^[בלמשהכו]/u.test(words[1]))return
    if(!first&&!titled&&(/^(?:לא|מופיע|חסר|שגוי)/u.test(name)||/^(?:[מלבכשה][א-ת]{3,}$|(?:אחר|אחרת|ככה|כך|שוב|עכשיו|תמיד|היום|מחר|כל|רק|גם|אתמול)(?![א-ת]))/u.test(name)))return
    // "זה מנועה לוי" needs a name that is one.
    if(/^מאת /u.test(text)&&!first&&!titled&&!familyName(words.at(-1)!))return
  }else{
    const written=capitals(words)
    if(me&&!(first==='name'||first==='word'&&written||titled)||!written&&!(first==='name'&&words.length<=3))return
    // "It is from Noa Levi" names the sender. "It is from March" does not.
    if(/ from (?!me)/iu.test(said.slice(0,said.length-name.length))&&!isPerson(words))return
    // "noa levi" gets its capital letters, "Will de Silva" has them.
    if(!written&&!words.some(word=>/^\p{Lu}/u.test(word)))words=words.map(word=>word.replace(/^\p{Ll}/u,letter=>letter.toUpperCase()))
    else if(!written)words=wordsIn(fullName(tidyName(personOf(words.join(' '))??{title:'',given:words,family:[]})))
  }
  // "This is Noa Cohen." can be the reader as well. It never takes the place of another name.
  return {kind:'sign',name:words.join(' '),...(me&&/^this is /iu.test(said)?{unsure:true as const}:{}),he}
}

const wrongName=new RegExp('^(?:(?:oops|sorry|oh|no|אופס|סליחה|לא)[,.! ]+)?(?:(?:that(?:\'s| is)|this is|it(?:\'s| is)|you (?:used|have|wrote|put)) (?:the|a) wrong name|(?:the |her |his )?(?:wrong name|name is (?:wrong|not right|not correct|incorrect))|זה לא השם הנכון|השם לא נכון|השם הזה לא נכון|השם שגוי|טעית בשם|שם לא נכון|(?:יש )?טעות בשם)[,.;:! -]+'+
  '(?:(?:it|she|he|that|this)(?:\'s| is| should be| should say)(?: called)? |(?:please )?(?:use|write|put|make it|change it to|say) |(?:בבקשה )?(?:תכתוב|תכתבי|כתוב|כתבי|תשנה ל-?|תשני ל-?|תשים|תשימי|שים|שימי|תחליף ל-?|תחליפי ל-?) ?|(?:her|his|the|my)(?: right| correct| real)? name is |the (?:right|correct) (?:one|name) is |should be |צריך להיות |צריכה להיות |זו |זה |זאת |היא |הוא |קוראים (?:לה|לו) |השם הנכון הוא |השם (?:שלה|שלו) )?([^,;:!?]+?)[.! ]*$','iu')
const complaint=/^(?:the|her|his|my|our|their|this|that|one) (?:\p{L}+ ){1,4}(?:is|was|are) (?:wrong|incorrect|not right|not correct|misspelled|spelled wrong|a mistake)$|^ה\p{L}+(?: \p{L}+){0,2} (?:לא נכון|לא נכונה|שגויה?|טעות|לא מדויקת?)$/iu
/** Every correction in the message, or nothing when it asks for something else as well. */
export function readCorrections(message:string,known:Known):Wish[]|undefined{
  const other=standIn(message,known.names?.()??[])
  if(!other)return readWishes(message,known)
  const {name,stand,text}=other,wishes=readWishes(text,(phrase,alone)=>{
    const found=known(phrase.replaceAll(stand,name),alone)
    return found&&phrase.includes(stand)&&found!=='person'?'name':found
  })
  return wishes&&(JSON.parse(JSON.stringify(wishes).replaceAll(stand,name)) as Wish[])
}
function readWishes(message:string,known:Known):Wish[]|undefined{
  // "ל נועה" with a space is "לנועה".
  const text=plain(unquoted(message)).replace(/(?<![\p{L}\p{N}'.-])(?:u|ur|pls|plz|thx|ty)(?![\p{L}\p{N}'.-])/gu,short=>({u:'you',ur:'your',pls:'please',plz:'please',thx:'thanks',ty:'thanks'})[short]!).replace(/(?<=^|\s)([בלמ]) (?=(\d|[א-ת]{2,}))/gu,(whole,letter:string,next:string,at:number,all:string)=>/\d/u.test(next)||firstName(all.slice(at+2).match(/^[א-ת'"״]+/u)?.[0]??'')?letter+'-':whole).replace(/(?<=^|\s)([ו]?[בלמהכ])(?=\d)/gu,'$1-')
  if(!text||text.length>420||text.split('\n').length>6||/[a-z][א-ת]/iu.test(text))return
  // "That is the wrong name, it should be Noa Cohen." The old name is not said.
  const name=text.match(wrongName)?.[1],words=name?newName(wordsIn(name),'ל'):[]
  if(name&&!/(?<!\p{L})(?:not|instead|לא|במקום)(?!\p{L})/iu.test(name)&&isPerson(words)&&personOf(words.join(' ')))return [{kind:'new',what:'name',now:words.join(' '),sure:true,named:true,mine:false,verb:'fix',topic:[],he:hebrewText(text)}]
  const wishes:Wish[]=[]
  // "My name is Noa Levi and my phone number is 050-7654321"
  const list=sentences(text).flatMap(sentence=>sentence.split(/(?:,|,?\s+and) (?=(?:my|the) [\p{L} -]{3,24} (?:is|are|has|changed) )|,?\s+and (?:(?:please|also|then) )*(?=(?:change|replace|swap|correct|update|rename) )|,? ו(?=(?:הטלפון|המספר|המייל|הכתובת|השם) שלי )|(?:, ו?| ו)(?=(?:החדש|החדשה|הנכון|הנכונה) (?:הוא|היא|זה) )|,? ו(?:גם )?(?=(?:ת(?:חליפ?י?ף?|שנ[הי]|תק[נן]י?|עדכ[נן]י?)|להחליף|לשנות|לתקן|לעדכן) )/iu))
    // "Change Dana to Noa and Tom to Tim"
    .flatMap(sentence=>{
      const two=sentence.match(/^((?:(?:please|also|then|and) )*(?:change|replace|swap|correct|update|rename) )(.+? (?:to|with|by|into) .+?),? and (.+? (?:to|with|by|into) .+)$/iu)??sentence.match(/^((?:(?:בבקשה|גם) )*ו?(?:תחליפי?|תחליף|החלף|החליפי|להחליף|תשנ[הי]|שנ[הי]|לשנות|תתקנ?י?|תתקן|תקן|לתקן|תעדכנ?י?|תעדכן|לעדכן) )(את .+?),? ו((?:גם )?את .+)$/u)
      return two?[two[1]+two[2],two[1]+two[3]]:[sentence]
    })
  const read=(part:Bare,whole='')=>{
    if(part.asked||asks.test(part.text)||open.test(part.text))return
    // "תגיד לאבי שהטלפון החדש שלי הוא …" is a message to Avi.
    if(/^(?:תגיד[יו]?|תאמר[יו]?|תספר[יו]?|תודיע[יו]?|תמסור|תמסר[יו]|להגיד|לומר|לספר|להודיע|למסור) ל[א-ת'"]+(?: [א-ת'"]+){0,2} ש[א-ת]/u.test(part.text))return
    const told=statement(part.text)
    if(told){
      const old=placeholder(part.text)??onlyOld(part.text,known)??replacement(part.text,known)??(told.news?undefined:doubted(told,known))
      if(old||told.denied)return old&&{...old,...(part.all?{all:true}:{}),...(part.title?{title:true}:{})}
    }
    // "The right number: 555-0188"
    const direct=placeholder(part.text)??onlyOld(part.text,known)??signature(part.text)??contact(part.text)??(whole&&!/\p{L}/u.test(part.text)?contact(whole.replace(/[\s.!]+$/u,'').replace(':','')):undefined)??replacement(part.text,known)??newAddress(part.text)
    // "The party moved to March 12" has a word that has to be found in the document.
    const found=direct?undefined:owned(part.text,known)??fresh(part.text),fact=direct||found?.kind==='new'&&!found.topic.length?undefined:changedFact(part.text)
    // "Change the viewing day to Friday": when no line says "viewing", the only day may be meant.
    const wish=direct??(fact?.kind==='fact'&&found?.kind==='new'&&found.named?{...fact,other:found}:fact??found)
    return wish&&{...wish,...(part.all?{all:true}:{}),...(part.title?{title:true}:{})}
  }
  for(let i=0;i<list.length;i++){
    const part=bare(list[i])
    if(!part.text)continue
    let wish=read(part,plain(list[i]))
    // "It is for Noa Cohen. Not Dana Levi."
    if(wish?.kind==='new'&&/^(?:and )?(?:not|instead of|rather than|ו?לא|במקום)(?!\p{L})/iu.test(list[i+1]??'')){
      const both=read(bare(list[i].replace(/[\s.!]+$/u,'')+', '+list[i+1]))
      if(both){wishes.push(both);i++;continue}
    }
    // "The name is wrong. It is Noa Cohen, not Dana Levi."
    if(!wish&&i+1<list.length&&complaint.test(part.text)&&read(bare(list[i+1])))continue
    // "It is not for Dana Levi. It is for Noa Cohen."
    if((!wish||wish.kind==='open'&&(onlyDenied.test(part.text)||!!statement(part.text)?.denied))&&i+1<list.length){
      const both=read(bare(list[i].replace(/[\s.!]+$/u,'')+', '+list[i+1]))
      if(both&&both.kind!=='open'){wish=both;i++}
    }
    if(!wish)return
    // "My old number was 555-0142. The new one is 555-0199."
    const old=wishes.at(-1),both=old?.kind==='open'&&old.was&&(wish.kind==='new'||wish.kind==='fact')&&sameKind(old,wish)?read(bare('Change '+old.was+' to '+wish.now)):undefined
    if(both)wishes[wishes.length-1]=both
    else wishes.push(wish)
  }
  // "The date is wrong. It is May 6." The second sentence says what is right.
  const clear=wishes.filter(wish=>{
    const right=wish.kind==='open'&&wish.says?wishes.find(other=>other.kind!=='open'&&sameKind(wish,other)):undefined
    if(right?.kind==='new'){right.sure=true;right.named=true}
    return !right
  })
  // A quotation mark without its partner belongs to the sentence and never to a name.
  const torn=clear.some(wish=>Object.values(wish).some(value=>typeof value==='string'&&(value.match(/(?<!\d)"/gu)?.length??0)%2))
  // "Change the name to Will instead of Dana": this is never one name.
  const joined=clear.some(wish=>/(?<!\p{L})(?:instead|rather than|במקום|ולא)(?!\p{L})/iu.test(wish.kind==='sign'?wish.name:wish.kind==='person'?fullName(wish.now):wish.kind==='new'&&wish.what==='name'?wish.now:''))
  return clear.length&&clear.length<=4&&!torn&&!joined?clear:undefined
}
function sameKind(a:Wish,b:Wish){
  const kind=(wish:Wish)=>wish.kind==='person'||wish.kind==='sign'?'name':wish.kind==='values'?wish.pairs[0].now.type:'what' in wish?wish.what:undefined
  const [one,two]=[kind(a),kind(b)],group=(what?:string)=>what==='number'?'phone':what==='day'?'date':what
  return !one||!two||group(one)===group(two)
}
