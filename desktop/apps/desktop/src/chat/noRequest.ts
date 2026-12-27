// Messages next to a document that ask for no change: praise, "there is no need to
// change the date", a question, news about somebody. A small model often rewrites the
// document for them. Every sentence has to be of this kind. With any other sentence
// the message is decided as before.

import type {Message} from './kinds'
import {onlyPolite,onlyPraise} from './requestWords'

const normal=(text:string)=>text.normalize().replace(/[\u0591-\u05c7]/gu,'').replace(/[’‘׳`]/gu,"'").replace(/[״“”„]/gu,'"').replace(/[^\S\n]+/gu,' ').trim().toLowerCase()
const sentences=(text:string)=>normal(text).split(/(?<=[.!?…;])\s+|\n+|\s+[–—-]\s+/u).map(part=>part.replace(/^(?:(?:oh|ok|okay|so|and|but|wow|haha|thanks|thank you|אה|אוקיי|אוקי|אז|אבל|וואו|תודה)[,.! ]+|(?:well|yes|no|great|perfect|טוב|כן|לא|מעולה|יופי)[,.!] ?)+(?=\S)/u,'').replace(/[\s.!…;)(:]+$/u,'').trim()).filter(Boolean)
const all=(parts:string[])=>new RegExp('^(?:'+parts.join('|')+')(?:,? (?:thanks|thank you|please|תודה|בבקשה)(?: (?:so much|very much|a lot|רבה))?)?$','u')

const thing='(?:letter|document|text|notice|invitation|invite|e-?mail|draft|message|note|offer|invoice|report|version|result|page|list|title|wording|tone|rest)'
const hebrewThing='ה(?:מכתב|מסמך|טקסט|הודעה|הזמנה|מייל|טיוטה|הצעה|חשבונית|דוח|גרסה|תוצאה|דף|רשימה|כותרת|ניסוח|טון|שאר|פתק)'
const edit='(?:change|edit|touch|fix|correct|rewrite|replace|alter|update|adjust|modify|redo|rephrase|improve)',edited='(?:changed|edited|touched|fixed|corrected|rewritten|replaced|altered|updated|adjusted|modified)'
const hebrewEdit='(?:שנות|החליף|תקן|עדכן|גע(?:ת)?|ערוך|שפר|נסח מחדש|כתוב מחדש|תקן)',hebrewEdits='(?:תשנ[היו]|תיגע[יו]?|תגע[יו]?|תחליף|תחליפ[יו]|תתקן|תתקנ[יו]|תעדכן|תעדכנ[יו]|תערוך|תערכ[יו])'
// "Do not change the date, change the time" has a second part after the comma.
const rest='(?! .*(?:(?<!\\p{L})(?:but|only|just|except|instead|rather|unless|until|if|when|and|אבל|רק|אלא|חוץ|עד ש|אם|כש[א-ת]+)(?!\\p{L})|[,:]))(?: .{1,70})?'
const same='(?:exactly |just |all )?(?:as (?:it |they )?(?:is|are|was|were)|as it stands|like (?:this|that)|the way (?:it is|they are)|how (?:it is|they are)|this way|that way|unchanged|the same|alone)',hebrewSame='(?:בדיוק |פשוט )?(?:ככה|כך|כמו ש(?:זה|הוא|היא|הם|היה|הייתה|היתה)|כפי ש(?:הוא|היא|זה)|ללא שינוי|בלי שינוי|אותו דבר)'
/** "There is no need to change the date." */
const leaves=all([
  '(?:(?:there is|there\'s|theres|i see|i have|we have) )?(?:really |absolutely )?no (?:need|reason) (?:to|for you to) '+edit+rest,
  '(?:(?:there is|there\'s) )?no need for (?:any |more |further )*changes?',
  '(?:(?:i|we) (?:need|want|have) |there are )?no (?:more |further |other )*changes?(?: (?:needed|necessary|required|from me|at all))*',
  '(?:please )?(?:do not|don\'t|dont|never) '+edit+rest,
  '(?:you )?(?:do not|don\'t|dont|needn\'t|need not) (?:need |have )?(?:to )?'+edit+rest,
  '(?:it|this|that|the '+thing+') (?:does not|doesn\'t) (?:need|require) (?:(?:any )?(?:changes?|changing|editing|corrections?)|to be '+edited+')',
  '(?:there is |there\'s )?nothing (?:else |more )?(?:needs to be '+edited+'|has to be '+edited+'|to (?:change|add|fix|correct|improve|complain about))',
  '(?:i|we) (?:would not|wouldn\'t|do not want to|don\'t want to|will not|won\'t) '+edit+' (?:it|this|that|a thing|anything|a word|a single word|a letter|the '+thing+')',
  '(?:please )?(?:just )?(?:leave|keep) (?:it|this|that|everything|all of it|the (?:rest of the |whole )?'+thing+') '+same,
  '(?:it|this|that|everything|the '+thing+') (?:can|should|may|must|has to) stay '+same,
  '(?:אין|לא) (?:צורך|צריכה?|צריך|צריכים|חייב|חייבת|חייבים|כדאי|סיבה|חובה) ל'+hebrewEdit+rest,
  '(?:בבקשה )?אל '+hebrewEdits+rest,'(?:בבקשה )?לא ל'+hebrewEdit+rest,
  '(?:אין צורך ב|בלי |ללא |אין )שינויים(?: נוספים| בבקשה)*',
  'אין (?:כאן |פה |לי )?מה ל(?:שנות|הוסיף|תקן|שפר)','(?:אני )?לא (?:הייתי משנה|הייתי נוגעת?|רוצה לשנות) (?:כלום|דבר|שום דבר|מילה|אף מילה|בזה כלום)',
  '(?:בבקשה )?(?:תשאיר[יו]?|השאר|השאיר[יו]|להשאיר|תשאירי|שמור על) (?:את )?(?:זה|הכו?ל|'+hebrewThing+'(?: הזה| הזאת| הזו)?) '+hebrewSame,
  '(?:זה|הכו?ל|'+hebrewThing+') (?:יכול |יכולה |צריך |צריכה )?(?:ל?הישאר|יישאר|תישאר|נשאר|נשארת) '+hebrewSame,
])

const good='(?:good|great|fine|perfect|excellent|wonderful|lovely|beautiful|nice|friendly|warm|clear|polite|professional|natural|simple|easy to read|well written|right|spot on|helpful|short and (?:sweet|clear)|concise|elegant|convincing|respectful|kind|fantastic|amazing|awesome|brilliant|super|cool|ok|okay|all right|alright|pleasant|calm|honest|sweet|cute|funny)'
const hebrewGood='(?:טוב|טובה|מצוין|מצוינת|מעולה|נהדר|נהדרת|מושלם|מושלמת|יפה|בסדר|אחלה|ידידותי|ידידותית|חם|חמה|ברור|ברורה|מנומס|מנומסת|מקצועי|מקצועית|טבעי|טבעית|פשוט|פשוטה|קליל|קלילה|נעים|נעימה|אלגנטי|אלגנטית|משכנע|משכנעת|מכבד|מכבדת|נכון|נכונה|מדויק|מדויקת|קולע|קולעת|מדהים|מדהימה|מקסים|מקסימה|אדיב|אדיבה|ענייני|עניינית|מתוק|מתוקה|נחמד|נחמדה|מצחיק|מצחיקה|כתוב היטב|כתובה היטב)'
const very='(?:(?:very|really|so|just|absolutely|quite|pretty|totally|already|now|also|much|simply) )*',hebrewVery='(?:(?:ממש|מאוד|מאד|פשוט|כל כך|לגמרי|כבר|עכשיו|גם|די|לי|באמת) )*'
// "Not stiff" is praise, "not friendly enough" and "not perfect" are not.
const without='(?:,? (?:and |but |yet )?(?:not|never|without being)(?: (?:at all|too|so|overly))* (?!'+good+'(?!\\p{L}))(?!.*enough)\\p{L}[\\p{L}\'-]*(?: at all)?)*',hebrewWithout='(?:,? (?:ו|אבל )?(?:לא|בלי להיות)(?: (?:מדי|יותר מדי|בכלל))? (?!'+hebrewGood+'(?![א-ת]))(?!.*מספיק)[א-ת]+(?: מדי| בכלל)?)*'
const it='(?:it|this|that|everything|the (?:whole |new )?'+thing+')',hebrewIt='(?:זה|הוא|היא|הכו?ל|'+hebrewThing+'(?: הזה| הזאת| הזו)?)'
const praises=all([
  '(?:'+it+'(?:\'s| is| looks| sounds| reads| feels| came out| turned out) |(?:looks|sounds|reads) )?'+very+good+'(?:(?:,| and|, and) '+very+good+')*'+without+'(?: (?:to me|now|already|as it is|like this|this way|indeed|for me))*',
  '(?:i|we) '+very+'(?:do )?(?:like|love|enjoy) (?:it|this|that|how .{2,40}|the '+thing+')(?: (?:a lot|very much|so much|now|already|like this|this way|as it is|the way it is))*',
  '(?:i am|i\'m|we are|we\'re) '+very+'(?:happy|pleased|satisfied|delighted|glad)(?: (?:with|about) (?:it|this|that|the '+thing+'))?(?: now)?',
  '(?:there is |there\'s )?not (?:a|one)(?: single)? (?:word|line|sentence) (?:too many|too much|too long|is missing|missing)','nothing is missing','(?:it )?(?:could not|couldn\'t) be better',
  '(?:that is |that\'s |this is |it is |it\'s )?(?:exactly|just|precisely) (?:right|it|like that|(?:what|how|the way) (?:i|we) (?:wanted|needed|want|need|imagined|like|meant|had in mind|was looking for|hoped for)(?: it)?)',
  '(?:well done|(?:good|great|nice|excellent) (?:job|work)|bravo|wow|you did (?:it|this|that) '+very+'well|this helps(?: me)?(?: a lot)?)',
  '(?:'+hebrewIt+' )?(?:(?:נראה|נראית|נשמע|נשמעת|יצא|יצאה|נקרא|נקראת|מרגיש|מרגישה) )?'+hebrewVery+hebrewGood+'(?:,? ו?'+hebrewVery+hebrewGood+')*'+hebrewWithout+'(?: (?:לי|מאוד|מאד|ככה|כך|עכשיו|בעיניי|בעיני))*',
  '(?:אני |אנחנו )?(?:'+hebrewVery+')?(?:אהבתי|אהבנו|אוהבת?|אוהבים|נהניתי|התאהבתי)(?: (?:את זה|את '+hebrewThing+'|מאוד|מאד|מזה|בזה|ככה))*',
  '(?:אני |אנחנו )?'+hebrewVery+'(?:מרוצה|מרוצים|שמחה|שמח|שמחים)(?: (?:מאוד|מאד|מזה|עם זה|מהתוצאה|מ'+hebrewThing+'))*',
  '(?:(?:ו)?אין (?:בו |בה |כאן |פה |שם )?(?:אף |ולו )?(?:מילה|שורה|משפט) (?:אחת |אחד )?(?:מיותרת|מיותר)|לא חסר (?:לי |בו |בה |כאן |פה )?(?:כלום|דבר|שום דבר)|אי אפשר (?:היה )?(?:יותר טוב|טוב יותר))',
  '(?:זה )?בדיוק(?: (?:זה|ככה|כך|נכון|(?:מה|כמו|איך|כפי) ש(?:רציתי|רצינו|הייתי צריכה?|הייתי צריך|חשבתי|דמיינתי|התכוונתי|אהבתי|ביקשתי|חיפשתי)))?','(?:כל הכבוד|עבודה (?:טובה|יפה|מצוינת|נהדרת)|וואו|זה (?:ממש |מאוד )?עוזר(?: לי)?(?: מאוד)?)',
])

// "Can you make it shorter?" and "אפשר לקצר?" are requests, with a question mark or without.
const request=/(?<!\p{L})(?:can|could|would|will) (?:you|we|it|this|that|the)(?! (?:say|agree|think|like (?:it|this|that)))|(?<!\p{L})(?:possible|please|maybe|how about|what about|why not|why don't|let's)(?!\p{L})|(?<![א-ת])(?:אפשר|ניתן|תוכל|תוכלי|תוכלו|יכול|יכולה|בבקשה|אולי|נוכל|בוא|בואי|מה עם|מה דעתך (?:ש|ל)[א-ת]+|למה (?:לא|שלא)|(?:יותר|פחות) [א-ת]+\?|[א-ת]+ יותר\?)(?![א-ת])|^(?:ל[א-ת]{3,}|ת[א-ת]{3,})(?![א-ת])/u
const questions=new RegExp('^(?:'+[
  '.*(?<!\\p{L})(?:do|don\'t|would|wouldn\'t) you (?:think|agree|say|like (?:it|this|that))(?!\\p{L}).*','.*(?:^|, |so )(?:should|shall|must|do) (?:i|we)(?!\\p{L}).*','(?:is|was|are|were) (?:it|this|that|the '+thing+'|she|he|there)(?!\\p{L}).*',
  '.+, (?:right|correct|ok|okay|yes|no|isn\'t it|isn\'t that so|don\'t you think)',
  // "זה בשביל נועה או בשביל דנה?" has no word that marks a question.
  '.+ או .+','.*(?:^|[ ,])(?:כדאי|צריך|צריכה|חשוב|מותר|עדיף|חובה|הגיוני|מתאים|מתאימה|מספיק|אסור|נחוץ)(?: לי| לנו)?(?: |$).*','.+, (?:נכון|לא|בסדר|טוב|אה|לא כך|מה דעתך|מה את אומרת|מה אתה אומר|את מסכימה|אתה מסכים)','(?:זה|זו|זאת|הוא|היא) [א-ת]+(?: [א-ת]+)?',
].join('|')+')\\?$','u')
const isPraise=(part:string)=>praises.test(part)||/, /u.test(part)&&part.split(/, (?:and |but |ו(?=אין|לא))?/u).every(piece=>praises.test(piece))
const asksOpinion=(part:string)=>questions.test(part)&&!request.test(part)

const kin='(?:sister|brother|mother|mom|mum|father|dad|husband|wife|son|daughter|kids?|children|neighbou?rs?|friends?|boss|colleagues?|aunt|uncle|cousin|grand(?:mother|ma|father|pa)|teacher|doctor|landlord|manager|partner|girlfriend|boyfriend|roommate|clients?|customers?)'
const hebrewKin='(?:אחותי|אחי|אמא|אמי|אבא|אבי|בעלי|אשתי|בתי|בני|הילדים|הבת|הבן|(?:ה)?(?:שכן|שכנה|שכנים|חבר|חברה|חברים|בוס|בוסית|מנהל|מנהלת|מורה|רופא|רופאה|לקוח|לקוחה|קולגה)|סבתא|סבא|דודה|דוד|בת דודה|בן דוד)(?: שלי| שלנו)?'
const wish=/(?<!\p{L})(?:should|must|needs?|wants?|would|please|shorter|longer|more|less|add|change|make|write|say|says|include|mention|instead|too|different|better|asked|told|to)(?!\p{L})|(?<![א-ת])(?:צריך|צריכה|צריכים|רוצה|רצתה|רצה|ביקש|ביקשה|אמרה? ש|אמר ש|בבקשה|יותר|פחות|להוסיף|לשנות|לכתוב|תוסיף|תוסיפי|תשנה|תשני|תכתוב|תכתבי|במקום|מדי|אפשר|כדאי)(?![א-ת])/u
/** "Dana Levi called me today, not Noa Cohen." and "My sister has a new phone, 0507654321." */
const news=new RegExp('^(?:'+[
  "(?!(?:i|we|it|this|that|the "+thing+")(?!\\p{L})).{2,40}? (?:just |already |also )?(?:called|phoned|rang|texted|e-?mailed|wrote|visited|met|saw|helped|thanked|invited|answered|contacted|reached|paid|sent|drove|picked) (?:to )?(?:me|us)(?!\\p{L}).*",
  '(?:my|our) (?:\\p{L}+ )?'+kin+'(?: \\p{L}+)? (?:has|have|got|has got|just got|bought) (?:a |an |his |her |their )?(?:new|different) .+',
  '(?!(?:אני|אנחנו|זה|'+hebrewThing+')(?![א-ת])).{2,40}? (?:התקשר(?:ה|ו)?|צלצל(?:ה|ו)?|סימס(?:ה|ו)?|כתב(?:ה|ו)?|ביקר(?:ה|ו)?|עזר(?:ה|ו)?|הזמין|הזמינ(?:ה|ו)|פגש(?:ה|ו)?|ראתה|ראה|ראו|ענ(?:ה|תה|ו)|שלח(?:ה|ו)?|חזר(?:ה|ו)?|בא(?:ה|ו)?|הגיע(?:ה|ו)?) (?:אליי|אלי|לי|אותי|אלינו|לנו|אותנו)(?![א-ת]).*',
  'ל'+hebrewKin+' יש .*(?:חדש|חדשה|חדשים|אחר|אחרת)(?![א-ת]).*','ה?'+hebrewKin+' (?:קנה|קנתה|קיבל|קיבלה|החליף|החליפה) .*(?:טלפון|מספר|מייל|כתובת|דירה|רכב|עבודה).*',
].join('|')+')$','u')

/** "There is no need to change the date." and nothing else that asks for something */
export function leavesAsIs(text:string){
  const parts=sentences(text)
  return !!parts.length&&text.length<300&&!/\?/u.test(text)&&parts.some(part=>leaves.test(part))&&parts.every(part=>leaves.test(part)||isPraise(part))
}
const no=/^(?:(?:no|nope|sorry|לא|סליחה)[, ]+)?(?:no|nope|no,? thanks?(?: you)?|neither(?: of (?:them|these|those|the two))?(?: one)?|none(?: of (?:them|these|those))?|nothing|never ?mind|forget (?:it|that|about it)|cancel(?: that| it)?|don't|do not|not now|skip (?:it|that)|לא|לא תודה|אף (?:אחד|אחת)(?: מהם| מהן)?|כלום|שום דבר|עזוב|עזבי|עזבו|תעזוב|תעזבי|לא (?:משנה|חשוב|עכשיו|צריך|צריכה)|ת?שכחי? מזה|ת?בטלי?|ביטול|אין צורך)$/iu
/** "No", "neither" and "never mind" after a question about the place. A model can take them for a request. */
export const declined=(text:string,answer:string)=>/^(?:I did not change anything|לא שיניתי כלום)|^(?:Good\. |מצוין\. )?(?:The document stays as it is|המסמך נשאר כמו שהוא)|“there too”|"גם שם"|“everywhere”|"בכל מקום"/u.test(answer)&&no.test(normal(text).replace(/[\s.!]+$/u,'').replace(/,? (?:thanks|thank you|please|תודה|בבקשה)$/u,''))
// "thanks", "ok thank you so much", "תודה": short replies often come without a full stop.
const thanked='(?:(?:(?:no|many|a thousand|a million) )?thanks|(?:no )?thank (?:you|u)|thx|tnx|ty|tysm|cheers|much appreciated|(?:לא |המון |אלף )?תודה|תנקס)(?: (?:so much|very much|a lot|a million|again|for (?:this|that|it|everything|(?:your|the) help)|you(?:\'re| are) the best|רבה|ענקית|לך|לכם|מראש|שוב|על (?:העזרה|הכו?ל|זה|כו?ל העזרה)))*'
const greeted='(?:hi|hello|hey|bye|good (?:morning|evening|night)|have a (?:nice|good|great) (?:day|evening|weekend)|היי|הי|שלום|ביי|להתראות|(?:בוקר|ערב|לילה|יום|שבוע) טוב|שבת שלום)'
const agreed='(?:ok|okay|great|perfect|good|nice(?: one)?|super|cool|wow|awesome|excellent|wonderful|lovely|amazing|alright|all (?:right|good|clear)|sounds good|got it|understood|noted|i see|fine(?: by me)?|no (?:problem|worries)|אוקיי?|אוקי|או קי+|בסדר(?: גמור)?|סבבה|יופי|מעולה|מצוין|אחלה|נהדר|מושלם|וואו|טוב|הבנתי|קיבלתי|ברור|אין בעיה)'
const smiles=/[👍👌🙏👏🎉💯✅💕😊🙂😀😃😄😁😍🥰🤩😉😎\u2764\u263a\ufe0f\u{1f3fb}-\u{1f3ff}]/gu
const short=(text:string)=>normal(text).replace(smiles,' ').replace(/[\s,.!…)(;:-]+/gu,' ').trim()
const thanksOnly=new RegExp('^(?:(?:'+thanked+'|'+greeted+')(?: |$))+$','u'),agreement=new RegExp('^(?:(?:'+thanked+'|'+greeted+'|'+agreed+')(?: |$))+$','u')
/** "Thanks!" gets an answer in the chat, and nothing else happens. */
export const polite=(text:string)=>onlyPolite(text)||thanksOnly.test(short(text))
/** Praise and nothing else, also "ok", "great, thanks" and "👍". */
export const onlyGood=(text:string)=>{const parts=sentences(text),said=short(text);return text.length<300&&(!said&&/\p{Extended_Pictographic}/u.test(text)||agreement.test(said)&&!thanksOnly.test(said)||!!parts.length&&(parts.every(isPraise)||onlyPraise(text)&&!polite(text)))}
/** "I can also make it shorter. Would you like that?" */
const offers=(text:string)=>/\?|(?<!\p{L})(?:i can|i could|i would|i'd|shall i|let me know|you (?:can|could|may|might)|if you)(?!\p{L})|(?<![א-ת])(?:אם תרצ[והי]|אם תרצי|אני יכולה?|אוכל|אשמח|אפשר|כדאי|מומלץ|ניתן|תוכלו|תוכלי?|רוצה|רוצים)(?![א-ת])/iu.test(text.replace(/[’׳]/gu,"'"))
/** Praise for the document. After an offer in the chat, "I like that" can also be a yes. */
export const praised=(text:string,answer:Message|undefined,document:string)=>onlyGood(text)&&answer?.role==='assistant'&&
  (answer.writing?answer.writing.id===document:!offers(answer.content))
/** Questions, news and praise, in any order, without a request. */
export function asksNoChange(text:string){
  const parts=sentences(text)
  return !!parts.length&&text.length<400&&parts.some(part=>!isPraise(part))&&parts.every(part=>isPraise(part)||leaves.test(part)||asksOpinion(part)||news.test(part)&&!/\?$/u.test(part)&&!wish.test(part))
}
