import {commonForms} from './hebrewForms.ts'

// What the words of one request support. A small local model often plans a
// program for a weekly plan, a table or a change to a letter. These rules never
// start anything. They only say whether the words allow it.

const normalized=(text:string)=>commonForms(text.normalize().replace(/[\u0591-\u05c7]/gu,'').replace(/[’׳]/gu,"'").replace(/[״“”]/gu,'"').replace(/[^\S\n]+/gu,' ').trim().toLowerCase())
const opening=/^(?:(?:please|pls|now|ok(?:ay)?|hi|hello|hey|great|good|perfect|nice|thanks|thank you|and|also|then|but|so|well|בבקשה|עכשיו|כעת|אוקיי|אוקי|טוב|יופי|מעולה|מצוין|תודה(?! ל(?:הם|הן|ו|ה|כולם)(?![א-ת]))|היי|שלום|וגם|גם|ואז|אז|אבל)(?=[\s,.!:–-])[\s,.!:–-]*)+/iu
const asking=/^(?:please |בבקשה,? |(?:can|could|would|will) (?:you|we) (?:please |also |maybe |just )*|i(?:'d| would) like (?:you )?to |i (?:want|need) (?:you )?to |let's |(?:please )?help me (?:to |with )?|i(?:'d| would) (?:appreciate|love) (?:it if you could |if you could )?|(?:האם )?(?:אפשר|תוכלי?|תוכלו|אתה יכול|את יכולה|נוכל)(?: בבקשה)? (?=ל[א-ת]{3})|אני (?:רוצה|צריך|צריכה|מבקש|מבקשת) (?:ש(?=ת[א-ת]{2})|(?=ל[א-ת]{3}))|(?:אשמח|הייתי (?:שמח|שמחה|רוצה)) (?:אם |ש)(?=ת[א-ת]{2})|בוא(?:י|ו)? (?=[נת][א-ת]{2})|(?:ל|ת)?(?:עזור|עזרי|עזר|עזרו|סייע|סייעי)(?: בבקשה)? (?:לי |לנו )?(?=[לב][א-ת]{3}))+/iu
function clauses(text:string){
  return normalized(text).split(/(?<=[.!?;])\s+|\n+|\s*[–—]\s*|\s-\s|,? (?:and then|and also|and|then|ואז|ואחר כך)\s+|\s+(?=ו(?:כתוב|תכתוב|הכן|תכין|צור|תיצור|בנה|תבנה|הוסף|הוסיפי|תוסיף|תוסיפי|הכנס|תכניס|קצר|קצרי|תקצר|תקצרי|שנה|שני|תשנה|תשני|מחק|מחקי|תמחק|תמחקי|הסר|הסירי|תסיר|תסירי)(?![א-ת]))/u)
    .map(part=>part.replace(opening,'').trim()).filter(Boolean)
}

// "Create a list of apps" asks for a list. Only the thing that is made counts,
// so stop at the first word that begins its description.
const create=/^(?:build|code|develop|implement|program|prototype|create|make|write|generate|design|draw up|set up|scaffold|produce|prepare|give|show|run|execute|test|debug|compile|deploy|i (?:want|need)|we need)\b(?: (?:me|us|up|for me|for us))?\s*/iu
const hebrewCreate=/^ו?(?:(?:ת|י|ל)?(?:בנה|בני|בנו|בנות)|ת?פתח[יו]?|לפתח|(?:ת|ל|תי|לי)?צור[יו]?|תיצרי|ליצור|צרי|להכין|ב(?:יצירת|בניית|פיתוח|כתיבת)|(?:ת|ל)?(?:כין|כיני|כינו)|הכ(?:ן|יני|ינו)|(?:ת|ל)?כת(?:ו)?ב(?:י|ו)?|לכתוב|(?:ת|ל)?ממש[יו]?|(?:ת|ל)?תכנת[יו]?|(?:ת|ל)?קודד[יו]?|(?:ת|ל)?עצב[יו]?|(?:ת)?עש(?:ה|י|ו)|לעשות|(?:ת|ל)?ייצר[יו]?|(?:ת)?תן|תני|תנו|(?:ת|ל)?הר(?:ץ|יץ|יצי)|(?:ת|ל)?בדוק|אני (?:רוצה|צריך|צריכה)|אנחנו צריכים|ת?תכנן|תכנני)(?![א-ת])(?: (?:לי|לנו|עבורי))?\s*/u
const describing=/\b(?:about|for|that|which|who|where|when|by|with|of|on|to(?![- ]?do\b)|from|in|at|using|so|because|explaining|comparing|describing|showing|covering)\b|[,;:!?]|\.(?=\s|$)|\s[–—-]\s|(?<![א-ת])(?:על|עם|של|עבור|בשביל|כדי|לפי|מתוך|בנושא|לגבי|אודות|שבו|שבה|אשר)(?![א-ת])|(?<=\s)ש(?!אל|יר|מות|מונה|בוע|בע|ל[וי]?ש|נתי|נים|ני|תי|יעור|ולחן|גר|יחה|לט|בת|טח|ש|עון|ער)(?=[א-ת]{3})/iu

const languages='python|javascript|typescript|html5?|css|react|vue|svelte|django|flask|kotlin|swiftui|rust|golang|c\\+\\+|c#|php|ruby|node(?:\\.js)?|bash|sql|ב?פייתון|ב?ג\'אווה(?: ?סקריפט)?'
const named=new RegExp('(?<![\\p{L}\\p{N}])(?:'+languages+'|web ?apps?|apps?|(?:web|mobile|desktop|software|phone) applications?|web ?sites?|web ?pages?|landing pages?|home ?pages?|software|'+
  'command[- ]line|cli|api|sdk|gui|codebase|source code|repo(?:sitory)?|backend|front ?end|micro ?services?|database schema|unit tests?|'+
  'dashboards?|trackers?|calculators?|timers?|stopwatch|converters?|simulators?|chat ?bots?|bots?|widgets?|plug-?ins?|browser extensions?|interactive|clickable|'+
  '(?:snake|tetris|arcade|browser|computer|video|platform|tic[- ]tac[- ]toe|memory|chess|pong|2d|3d) games?|'+
  'ו?ה?(?:אפליקצי(?:ה|ית|ות)|יישומון|תוכנה|תוכנת|סקריפט|אתר|אתרי? אינטרנט|דף (?:נחיתה|אינטרנט|ווב|הבית)|שורת פקודה|בסיס נתונים|קוד|מחשבון|טיימר|סטופר|שעון עצר|דשבורד|לוח (?:מחוונים|בקרה)|'+
  'מעקב|בוט|צ\'אטבוט|תוסף|סימולטור|ממיר|אינטראקטיבי(?:ת)?|משחק (?:מחשב|דפדפן|סנייק|נחש|טטריס|זיכרון|איקס עיגול|איקס-עיגול)))(?![\\p{L}\\p{N}])','iu')
const programming=/^(?:code|implement|program|prototype|compile|debug|deploy|scaffold)\b|^ו?(?:ת|ל)?(?:תכנת|קודד|ממש)[יו]?(?![א-ת])/iu
const everyday=/\b(?:(?:science|school|art|craft|diy|research|garden|renovation|home|class|group|history) projects?|plans?|schedules?|timetables?|calendar|agenda|itinerary|lists?|check-?lists?|tables?|charts?|comparisons?|menus?|recipes?|meals?|dinner|lunch|breakfast|snacks?|routines?|workouts?|exercises?|budgets?|names?|ideas?|tips?|suggestions?|questions?|quiz|answers?|sentences?|paragraphs?|stor(?:y|ies)|poems?|songs?|lyrics|jokes?|riddles?|speech|toast|messages?|e-?mails?|letters?|notes?|posts?|captions?|tweets?|repl(?:y|ies)|summar(?:y|ies)|outlines?|overviews?|explanations?|descriptions?|definitions?|translations?|titles?|headlines?|slogans?|subject lines?|timelines?|strateg(?:y|ies)|goals?|examples?|essays?|articles?|tutorials?|roadmaps?|templates?|(?:cheat|info(?:rmation)?|fact|tip|work|sign[- ]?(?:up|in)|attendance|score) ?sheets?|one[- ]pagers?|handouts?|flyers?|leaflets?|brochures?|newsletters?|notices?|contracts?|copy|content|text|analysis|arguments?|faq|hashtags|haikus?|limericks?|dialogues?|conversations?|scenes?|rules|reviews?|invitations?|cards?|greetings?|wishes|bio|cv|resume|reports?|memos?|proposals?|guides?|documents?|instructions|directions|steps|vocabulary|words?|flashcards?|sketch|garden|playlist|syllabus|curriculum|lesson|training|study|apolog(?:y|ies)|eulog(?:y|ies)|obituar(?:y|ies)|vows|(?:seating )?arrangements?|nicknames?|usernames?|passwords?|acronyms?|mnemonics?|pitch(?:es)?|ads?|adverts?|advertisements?|announcements?|prayers?|blessings?|excuses?|monologues?|testimonials?|petitions?|surveys?|condolences|thank[- ]you|cheers?)\b|(?<![א-ת])ו?ה?(?:פרויקט (?:מדעי|לימודי|אמנות|יצירה|גמר|שיפוץ|כיתתי|משפחתי)|תוכני(?:ת|ות)|תכני(?:ת|ות)|לוח(?:ות)?|רשימ(?:ה|ת|ות)|טבל(?:ה|ת|אות)|תפריט|מתכו(?:ן|נים)|ארוח(?:ה|ת|ות)|שגר(?:ה|ת)|אימו(?:ן|נים)|תרגיל(?:ים)?|תקציב|שמות|רעיו(?:ן|נות)|טיפים|הצע(?:ה|ת|ות)|שאלות|שאלון|משפט(?:ים)?|פסק(?:ה|ת|אות)|סיפור(?:ים)?|שיר(?:ים)?|בדיח(?:ה|ות)|נאום|ברכ(?:ה|ת|ות)|הודע(?:ה|ת|ות)|מיילי?ם?|אימייל(?:ים)?|דוא"ל|מכתב(?:ים)?|סיכום|הסבר(?:ים)?|תיאור|הגדר(?:ה|ות)|תרגום|כותר(?:ת|ות)|ציר זמן|אסטרטגי(?:ה|ית)|דוגמ(?:ה|אות)|חיבור|מאמר(?:ים)?|טקסט|תוכן|פוסט(?:ים)?|כללים|דיאלוג|חמשיר|הזמנה|כרטיס|סידור|השווא(?:ה|ת)|דו"?ח(?:ות)?|מסמך|ד(?:ף|פי) (?:מידע|עזר|הסבר|הנחיות|עבודה)|עלון|פל(?:אייר|ייר)|ניוזלטר|חוזה|נוהל|מודעה|מדריך|מצגת|הוראות|צעדים|מילים|מילות|אוצר מילים|גינה|מערך|סדר יום|מסלול|יומן|התנצלות|הספד|נדרים|נדרי|כינו(?:י|יים)|שמות משתמש|סיסמ(?:ה|ת|אות)|תפיל(?:ה|ת)|עצומה|סקר|חיד(?:ה|ות|ון)|חרוז(?:ים)?|מונולוג|תירו(?:ץ|צים)|סידורי? ישיבה|תודה)(?![א-ת])/iu

// Without any of these the request is probably in another language. These
// rules then have no opinion, and the model decides alone as before.
const english=/\b(?:the|with|my|your|our|you|it|are|can|could|would|should|how|what|which|who|when|where|why|does|did|this|that|these|please|from|about|into|and|for|make|create|build|write|give|show|suggest|plan|translate|explain|compare|list|summari[sz]e|convert|calculate|help|tell|recommend|organi[sz]e|find|describe|prepare|generate|draw|design|code|develop|implement|program|need|want|have|were|his|she|they|not|our|i'm|it's|i live|i am)\b/iu
const technical=new RegExp(named.source+'|\\b(?:code|programs?|programming|scripts?|bugs?|functions?|compil(?:e|er)|debug|refactor|repository|tests?|librar(?:y|ies)|packages?|modules?|server|database|project)\\b|(?<![א-ת])ו?[הבל]?(?:קוד|תוכנה|תכנות|סקריפט|באג|פונקציה|בדיקות|ספרייה|חבילה|מודול|שרת|פרויקט)(?![א-ת])','iu')

// "Show the calculation" and "tell me about apps" don't ask to create anything.
const showing=/^(?:give|show|prepare|draw up|run|execute|test)\b|^(?:ת?תן|תני|תנו)(?![א-ת])/iu
const telling=/^(?:plan|explain|describe|tell|summari[sz]e|compare|suggest|recommend|list|translate|discuss|teach|define|name)\b|^(?:ת?הסבר|הסבירי|תסביר[י]?|ספרי? לי|תספרי? לי|ת?סכם|תסכמי|סכמי|ת?שווה|השווה|השווי|הצע|הציעי|ת?ציעי?|המלץ|תמליץ|ת?תרגם|תרגמי|למד|תלמד|הגדר|תגדיר)(?![א-ת])/iu
// A safety net: such a request is never clearly something else than software.
const creating=/\b(?:build|creat|mak|develop|cod|program|implement|design|writ)(?:e|ing)?\b|(?<![א-ת])(?:ו?[לתבנ]?(?:בנות|בנה|בניית|פתח|פיתוח|יצור|יצירת|צור|הכין|כין|הכנת|כתוב|כתיבת|עשות|עשה|תכנת|תכנות|עצב)|ממש|הכן|צרי|בני)(?![א-ת])/iu
// "Word counter" and "memory card game" name a program, although words and cards
// are something to read. A meal planner is usually a table.
const gadget=/\b(?:games?|editors?|counters?|pickers?|generators?|machines?|players?|makers?|viewers?|scanners?)\s*$|^(?:מונה|מחולל|עורך(?! דין)|מגריל|נגן|יומן תורים)(?![א-ת])/iu
// So does something to build that keeps the score or lets people tick things off.
const building=/^(?:build|develop|design|code|program)\b|^ו?(?:ת|ל)?(?:בנה|בני|בנו|בנות|פתח|פתחי|תכנת|עצב)(?![א-ת])/iu
const usable=/\b(?:i|we|you|they|he|she|people|users?|kids|children|guests|players|students|visitors) can (?:tick|check|click|tap|cross|drag|play|type|enter|edit|sort|filter|search|log|track|swipe)\b|\b(?:with|keeps?|shows?|counts?|saves?) (?:an? |the )?(?:high ?)?(?:scores?|scoring|points|buttons?|login|sounds?|animations?|reminders?)\b|שאפשר (?:לסמן|ללחוץ|לשחק|לגרור|להקליד|לערוך|למיין|לסנן|לחפש)|(?<![א-ת])(?:עם|ששומר(?:ת)?|שמציגה?) (?:ה)?(?:ניקוד|כפתור(?:ים)?|התחברות|תזכורות|צלילים|אנימצי(?:ה|ות))/iu
// The main word comes last in "quiz app" and "website description", and first
// in the same Hebrew phrases.
function asksForText(thing:string){
  const at=(words:RegExp)=>[...thing.matchAll(new RegExp(words.source,'giu'))].map(match=>match.index)
  const text=at(everyday),program=at(named)
  if(!text.length||gadget.test(thing)||/\b(?:interactive|clickable)\b|אינטראקטיבי|(?<![א-ת])תו?כנית ב?(?:פייתון|ג'אווה)/u.test(thing))return false
  return !program.length||(/[א-ת]/u.test(thing)?Math.min(...text)<Math.min(...program):Math.max(...text)>Math.max(...program))
}

export const mentionsSoftware=(text:string)=>technical.test(normalized(text))

// "A script that renames files" is a program. "A script for a toast" is not.
const working=/\b(?:script|tool|utility|program)s? (?:that|which|to) \p{L}|(?<![א-ת])(?:כלי|סקריפט|תוכנה|תוכנית) ש[א-ת]{3}/u
const spoken=/\b(?:toast|wedding|speech|video|movie|film|podcast|sketch|scene|commercial|radio|(?:phone|sales) calls?|voicemail|presentation|interview|meditation|theat(?:er|re)|actors?)\b|חתונה|נאום|סרט|סרטון|פודקאסט|הצגה|שיחת|מצגת|ריאיון|ראיון/u

// The Hebrew word for "program" also means "plan". These verbs belong to a program.
const running=/(?<![א-ת])תו?כנית ש(?:ממיר|מחשב|סופר|קורא|כותב|מדפיס|בודק|סורק|מוריד|מוחק|ממיי?נ|שולח|פותח|שומר|מציג|מזהה|מוצא|מקבל|מבקש|יוצר|מייצר|מפצל|מאחד|מעתיק|מנתח|פותר|מתרגמ|משנה)[הת]?(?![א-ת])/u
// A quiz or a form "as a PDF" is something to read or to print.
const asFile=/\b(?:as|in|into) (?:an? )?(?:printable |editable |new )?(?:pdf|docx|(?:microsoft |ms )?word)\b|(?<![א-ת])(?:[בכ][־-]?)(?:(?:קובץ|מסמך|פורמט) )?(?:pdf|docx|word|וורד)(?![\p{L}])/iu
const converting=/\b(?:that|which|turns?|converts?|exports?|merges?|reads?|opens?)\b|(?<![א-ת])ש(?:ממיר|מייצא|קורא|פותח|מאחד|הופכ?)/iu

// What one part of a request asks to make: "a letter" in "write a letter to the bank".
function wanted(request:string){
  const verb=request.match(create)??request.match(hebrewCreate)
  if(!verb)return
  const rest=request.slice(verb[0].length),end=rest.search(describing)
  // "Prepare me for a talk" names no thing.
  return end===0||/^(?:אותי|אותנו)(?![א-ת])/u.test(rest)?'':(end>0?rest.slice(0,end):rest).split(' ').slice(0,8).join(' ')
}
// "The letter" or "את המכתב" refers to one that exists.
const existing=/^(?:the|this|that|these|those|it|its|my|our|your)\b|^את(?![א-ת])/u

/** What the words ask for. `software`: 'named' and 'none' are clear, 'possible' is not.
 * `text`: they ask for something new to read, such as a plan, a table or a letter.
 * `question`: they only ask. Undefined for a request in another language. */
export function requestWords(text:string):{software:'named'|'possible'|'none',text:boolean,question:boolean}|undefined{
  if(!/[א-ת]/u.test(text)&&!english.test(text))return
  let software:'possible'|'none'='none',reading=false,questions=0,making=false // making: something is asked for that has no program in it
  const parts=clauses(text)
  for(const clause of parts){
    const request=clause.replace(asking,'').replace(opening,'')
    if(question.test(request))questions++
    const thing=wanted(request)
    if(thing===undefined){
      if(question.test(request)||telling.test(request))making=true
      continue
    }
    making=true
    // "Write to the bus company. We want 15 % back." The wish belongs into the letter.
    if(reading&&/^(?:i|we) (?:want|need)\b|^אני (?:רוצה|צריך|צריכה)(?![א-ת])/iu.test(request)&&!named.test(thing))continue
    if(programming.test(request))return {software:'named',text:false,question:false}
    if(running.test(request)||building.test(request)&&usable.test(request))software='possible'
    else if(/^["']/u.test(thing.trim()))reading=true // the words to write are given
    else if(asksForText(thing))reading||=!existing.test(thing)
    else if(named.test(thing)||working.test(request)&&!spoken.test(request))return {software:'named',text:false,question:false}
    else if(thing.trim()&&(!showing.test(request)||technical.test(request)))software='possible'
  }
  const only=questions>0&&questions===parts.length,all=normalized(text)
  // "Fix the bug in this script" makes nothing new, but it is about a program.
  if(!only&&!reading&&(!making&&technical.test(all)||creating.test(all)&&named.test(all)))software='possible'
  if(software==='possible'&&asFile.test(all)&&!converting.test(all))return {software:'none',text:true,question:false}
  return {software,text:reading,question:only}
}

// "Write a function that reverses a string" and "fix the bug in this code" are
// answered with code in the chat. They don't need a project.
const shortCode=/\b(?:functions?|snippets?|regex(?:es)?|regular expressions?|formulas?|one-?liners?|query|queries)\b|(?<![א-ת])ו?[הבל]?(?:פונקצי(?:ה|ת|ות)|נוסח(?:ה|ת|אות)|שאילת(?:ה|ת|ות)|ביטוי רגולרי)(?![א-ת])/iu
const writes=/^(?:write|prepare|give|show)\b|^ו?(?:ת|ל)?(?:כת(?:ו)?ב[יו]?|כתוב|הכ(?:ן|יני|ינו)|כין|כיני|להכין|תן|תני|תנו)(?![א-ת])/iu
/** The words allow a program, and they ask to make something. "Write an apology"
 * needs a technical word for that, "set up a small server" does not. */
export function mayBeProgram(text:string){
  return requestWords(text)?.software==='possible'&&!shortCode.test(text)&&clauses(text).some(clause=>{
    const request=clause.replace(asking,'').replace(opening,''),thing=wanted(request)?.trim()
    return !!thing&&(!writes.test(request)||technical.test(request)||gadget.test(thing))
  })
}

// Once the local model has planned a program for "תבנה לי מונה מילים", these words
// leave no doubt. It answers a second question about them with "chat". This
// happens in Hebrew only, and "help me build a habit" needs that question.
const hebrewProgram=/^(?:מונה|מחולל|מגריל|עורך טקסט|מערכת(?! (?:יחסים|חינוך))|כלי(?! (?:נגינה|עבודה))|פלטפורמ[הת]|ממשק|חנות (?:אינטרנטית|מקוונת)|פורטל|פורום|מסד נתונים|דף בית|יומן תורים|פנקס כתובות)(?![א-ת])/u
const hebrewBuilt=/^(?:משחק|חנות|גלרי[הת]|בלוג|שעון|מילון|עורך|נגן|עמוד)(?![א-ת])/u,hebrewBuild=/^ו?[תל]?(?:בנה|בני|בנו|בנות|פתח|פתחי|פתחו)(?![א-ת])/u
export const asksToBuild=(text:string)=>clauses(text).some(clause=>{
  const request=clause.replace(asking,'').replace(opening,''),thing=wanted(request)
  return !!thing&&!showing.test(request)&&!/מערכת (?:ה?שעות|שיעורים)/u.test(request)&&(hebrewProgram.test(thing)||hebrewBuild.test(request)&&hebrewBuilt.test(thing))
})

// A change to the selected document. A clear wording is recognized here in
// both languages. For any other wording the model decides, with the document
// and the conversation in view.
const question=/^(?:(?:what|who|whom|whose|which|when|where|why|how)\b|(?:is|are|was|were|should|shall|may|am) \S|(?:do|does|did|have|has) (?:i|you|we|they|he|she|the|this|these|those|my|your|our|people|any|all)\b)|^(?:מה|מי|למי|איז(?:ה|ו)|אילו|מתי|איפה|היכן|למה|מדוע|איך|כיצד|כמה|האם|לדעתך|מהו|מהי|יש(?=[^.]*\?)|זה (?:בסדר|טוב|ארוך|קצר)[^.]*\?)(?![א-ת])/iu
// "Translate this sentence: …" and "Add 5 and 7" bring their own material.
const supplied=/\b(?:this|the following|these|following)(?: [\p{L}]+)?\s*:\s*\S|^(?:translate|rewrite|correct|fix|shorten)[^:]{0,40}:\s*\S|^add (?:up|together|\d|these|those)\b|^(?:complete|finish|continue|sort|order|round|number|count|raise|lower|increase|double)\b[^:]{0,40}:\s*\S|^(?:ת?תרגם|תרגמי|ת?נסח|ת?קצר|ת?תקן|ת?שלים|השלם|ת?משיך|המשך|ת?מיין|ת?סדר|ת?עגל|ת?ספור)[^:]{0,40}:\s*\S/iu
const definite='(?:it|this|that|them|these|those|the|its|my|our|each|every)'
const part='the (?:letter|document|text|tone|style|title|memo|report|list|proposal|guide|draft|message|invitation|first|second|third|last|opening|ending|introduction|conclusion)'
const change=new RegExp('^(?:'+[
  '(?:shorten|lengthen|condense|trim|tighten|simplify|rewrite|reword|rephrase|revise|redo|proofread|polish|soften|expand|extend|elaborate|reorder|reorganize|restructure|reformat|personalize)\\b',
  '(?:edit|improve|correct|fix|update|change|adjust|modify|alter|refine|tweak|rework|refresh|shift|switch|cut|reduce|move|put|turn|make|keep|give|split|merge|combine|translate|strengthen|highlight|emphasize|clarify|format|number|swap|leave)\\b(?: down| out| up)?(?: (?:all|both|only|just|more|(?:all|some|most|half|part|any) of))? (?:'+definite+'\\b(?! (?:chat|conversation|app|file|folder)\\b)|"\\S)',
  'write (?:it|this|the (?:letter|document|text|report|memo|proposal|message|guide|note|summary|invitation|list|plan|draft))\\b',
  '(?:fix|correct) (?:any |all )?(?:typos?|grammar|spelling|mistakes?|errors?|punctuation)\\b',
  '(?:remove|delete|drop|take out|get rid of|leave out|replace|substitute|include|insert|append|mention|add|incorporate)\\b',
  // "Please note that I cannot work on Tuesday" may be news for the reader.
  '(?:say|state|write|note(?! that (?:i|my|we|our)\\b)|stress|emphasi[sz]e|point out|make clear) that\\b(?! (?:again|in|to|with|like)\\b)',
  '(?:tell|inform|remind|let|ask) (?:him|her|them)\\b(?: know)? (?:that|about|to|if|whether|for)\\b',
  'use (?:a|an|the|my|our|more|less|fewer|only|simpler|shorter|plain|formal|informal|british|american|bullet)\\b',
  '(?:only|just) (?:keep )?the [a-z]+(?: [a-z]+){0,2}[.! ]*(?:please)?[.! ]*$|boil (?:it|this|that) down\\b',
  '(?:start|begin|open|end|close|finish|sign off|sign)\\b(?: '+definite+'(?: [a-z]+)?)? (?:with|by|on|as|off)\\b',
  '(?:explain|describe|say|state)\\b.{0,60}\\b(?:in more detail|more (?:clearly|simply|briefly|gently|politely)|better|differently|further)\\b',
  'translate (?:in)?to \\p{L}+',
  'mind (?!(?:telling|explaining|answering|helping|sharing|sending|checking|writing|creating|waiting|reading|reminding|showing|calculating|looking|giving me|making (?:a|me))\\b)[a-z]+ing\\b',
  '(?:(?:a )?(?:bit|little|much|slightly|even|far|lot|way|somewhat) )*(?:(?:shorter|longer|simpler|warmer|friendlier|softer|clearer|stronger|nicer|kinder|politer|funnier|tighter|briefer|calmer|firmer|lighter)|(?:more|less) (?:[a-z]+(?:al|ive|ful|ous|ly|ic|ent|ant|able|ible|ed|ing|y)|polite|direct|concise|strict|warm|personal|simple))\\b.{0,40}$',
  '(?:(?:it(?:\'s| is)|this is|that(?:\'s| is)|the [a-z]+ is|still|way|a bit|a little) )*too (?!bad|kind|funny|good|late|cool|sweet|nice|easy|true)[a-z]+\\b',
  '(?:i(?:\'d)? (?:want|need|prefer|like|would like|would prefer)|i would like) (?:it|this|'+part+')\\b',
  '(?:it|this|'+part+'(?: [a-z]+)?) (?:should|must|needs? to|has to|ought to|could)\\b',
  '(?:the|my|our|his|her|their) [\\p{L}-]+(?: [\\p{L}-]+){0,3} (?:should|must|needs? to|has to|ought to) (?:be|say|read|start|begin|end|come|go|have|include|sound|mention)\\b',
  // "Raise the rent to 4,500." The local model answered why that is not possible.
  '(?:raise|lower|increase|decrease|round) (?:it|this|them|the|all|every|each)\\b(?! number \\d)|(?:double|triple|halve) (?:it|this|them|(?:the|every|each) (?:price|amount|number|fee|rent|deposit|budget|quantity|cost|total|sum|size|portion|time|length)s?)\\b',
  '(?:rename|postpone|delay|reschedule|sort|address|date|mark|bold|underline|italici[sz]e|capitali[sz]e|spell out|bring forward|push back) (?:it|this|them|the|our|all|every|each)\\b|call (?:it|this|him|her|them)\\b(?! (?:a day|now|later|tomorrow|back)\\b)',
  '(?:finish|continue|complete) (?:it|this|the (?:letter|document|text|list|story|section|paragraph|sentence|memo|report|proposal|guide|draft|message|speech|table|schedule|plan))\\b',
  'set (?:it|this|(?:the|my|our) [\\p{L}-]+(?: [\\p{L}-]+){0,2}) (?:to|for|at|in)\\b',
  '(?:tell|inform|remind) (?:him|her|them|everyone)\\b|let (?:him|her|them|everyone) know\\b|ask (?:him|her|them) (?!out\\b)|ask for (?:an?|the|my|our)\\b',
  '(?:thank|invite|congratulate) (?:him|her|them|everyone)\\b|apologi[sz]e\\b|(?:offer|promise) (?:him|her|them|to|an?)\\b|wish (?:him|her|them)\\b',
  // "They get 10% off if they pay in cash."
  '(?:they|he|she|the [\\p{L}]+) (?:(?:should|will|can|may|must) )?(?:gets?|receives?|(?<=should |must )have) [^?]{0,24}(?:\\bdiscount|(?:%|percent) off)\\b|(?:an? )?(?:extra )?\\d+(?:[.,]\\d+)? ?(?:%|percent) (?:off|discount)\\b|(?:an? )?discount of \\S*\\d',
  // "Noa instead of Dana." "The name is Noa, not Dana."
  '(?:[\\p{L}\\p{N}.:/-]+ ){1,5}instead(?: of (?:[\\p{L}\\p{N}:/-]+[ ]?){1,4})?[.! ]*$|(?:the|my|his|her|our|its) [\\p{L} ]{2,30} (?:is|are) [^,.?!]{1,40}, not [^,.?!]{1,40}[.! ]*$|[\\p{L}\\p{N}:/-]+(?: [\\p{L}\\p{N}:/-]+)?, not [\\p{L}\\p{N}:/-]+(?: [\\p{L}\\p{N}:/-]+)?[.! ]*$',
].join('|')+')','iu')
// In Hebrew "את" and "אותו" mark a definite object, so "כתוב את המכתב" is a
// change and "כתוב מכתב" is a new letter.
const object='(?:את(?= )|אותו|אותה|אותם|אותן|זה|שזה|שהוא|שהיא|שה[א-ת]+|מחדש|שוב)'
const hebrewDiscount='(?:(?:ת|ל|נ|ני)?(?:תן|תני|תנו|יתן|תת|עשה|עשי|עשו|עשות|עניק|עניקי|העניק|ציע|ציעי|הציע)|מגיעה?|הם (?:מקבלים|יקבלו)|ש?(?:יקבלו|יקבל|תקבל)) (?:(?:גם|עוד|בבקשה|עכשיו) )*(?:(?:לו|לה|להם|להן|ל(?!י(?![א-ת])|נו(?![א-ת])|ך(?![א-ת]))[א-ת]{2,}(?: [א-ת]+)?) [^?]{0,40}?)?(?:(?:(?!(?:לי|לנו|לך) )\\S+ (?:אחוז(?:ים)? )?)?הנח(?:ה|ת))(?![א-ת])|(?:תוזילי?|להוזיל|הוזל|הוזילי|נוזיל)(?![א-ת])|(?:הנחה של \\S*\\d|\\d+(?:[.,]\\d+)? ?(?:%|אחוז(?:ים)?) הנחה)'
const hebrewChange=new RegExp('^ו?(?:'+[
  '(?:(?:השאר|השאירי|השאירו|תשאיר|תשאירי|תשאירו|להשאיר|שמור|שמרי|תשמור|תשמרי|לשמור) (?:לי |בו |בה )?)?רק (?:את )?ה[א-ת]+',
  '(?:ת|ל)?(?:תמצת|תמצתי|תמצתו|קצר|קצרי|קצרו|צמצם|צמצמי|צמצמו|פשט|פשטי|פשטו|שכתב|שכתבי|שכתבו|רכך|רככי|חזק|חזקי|קיצור)(?![א-ת])',
  '(?:ת|ל)?(?:האר(?:ך|כי|כו)|אר(?:יך|יכי|יכו)|הרח(?:ב|יבי|יבו)|רח(?:יב|יבי|יבו))(?![א-ת])',
  '(?:ת|ל)?(?:נסח|נסחי|נסחו|כתוב|כתבי|כתבו|ערוך|ערכי|ערכו|תקן|תקני|תקנו|שפר|שפרי|שפרו|עדכן|עדכני|עדכנו|שנה|שני|שנו|תרגם|תרגמי|תרגמו|סדר|סדרי|הפוך|הפכי|הזז|הזיזי|עשה|עשי|עשו|חלק|חלקי|אחד|אחדי|הדגש|הדגישי|הבהר|הבהירי|עשות|שנות|הדגיש|הבהיר|הזיז)(?![א-ת]) (?:(?:קצת|לי|בבקשה|גם) )*'+object+'(?![א-ת])',
  '(?:ת|ל)?(?:כתוב|כתבי|גיד|גידי|אמור|אמרי) ש(?:אני|אנחנו|אנו|הוא|היא|הם|הן|יש|אין|לא|כל|זה|זו|אפשר|ה[א-ת]{3,})(?![א-ת])',
  '(?:ת|ל)?(?:גיד|גידי|אמור|אמרי|ודיע|ודיעי|בקש|בקשי) (?:לו|לה|להם|להן|ממנו|ממנה|מהם) [של][א-ת]{2}',
  'תהפוך (?:את|אותו|אותה)','תזיז (?:את|אותו|אותה)','תדגיש(?![א-ת])','תבהיר(?![א-ת])','תשנה(?![א-ת])(?! (?:את )?ה?נושא)',
  '(?:הסר|הסירי|הסירו|תסיר|תסירי|להסיר|מחק|מחקי|מחקו|תמחק|תמחקי|למחוק|הורד|הורידי|תוריד|תורידי|להוריד|השמט|תשמיט|החלף|החליפי|תחליף|תחליפי|להחליף)(?![א-ת])',
  '(?:הוסף|הוסיפי|הוסיפו|תוסיף|תוסיפי|תוסיפו|להוסיף|הכנס|הכניסי|תכניס|תכניסי|להכניס|ציין|צייני|ציינו|תציין|תצייני|לציין|(?:הזכר|הזכירי|תזכיר|תזכירי|להזכיר)(?! לי)|שלב|תשלב|לשלב|תכלול|לכלול)(?![א-ת])',
  '(?:תשתמש|תשתמשי|השתמש|השתמשי|להשתמש|תסיים|תסיימי|סיים|סיימי|לסיים|תתחיל|תתחילי|התחל|התחילי|להתחיל|תפתח|תפתחי|חתום|חתמי|תחתום|תחתמי|לחתום)(?![א-ת]) (?:[א-ת]+ )?(?:ב[א-ת\'"-]+|את)',
  '(?:תן|תני|תנו|ת[יו]תן|לתת) (?:לו|לה|למסמך|למכתב|לטקסט|לזה|להצעה)(?![א-ת])',
  // "Give them a discount" has no "את" in Hebrew.
  hebrewDiscount,
  '(?:הסבר|הסבירי|תסביר|תסבירי|להסביר|תאר|תארי|תתאר) .{0,60}(?:ביתר פירוט|בפירוט רב יותר|יותר לעומק|טוב יותר|פשוט יותר|אחרת)',
  '(?:(?:קצת|מעט|הרבה|עוד|טיפה) )*(?:יותר|פחות) [א-ת]+[.! ]*(?:בבקשה)?[.! ]*$',
  '(?:(?:קצת|מעט|הרבה|עוד|טיפה) )?[א-ת]+ יותר(?: ו[א-ת]+ יותר)?[.! ]*(?:בבקשה)?[.! ]*$',
  '(?:(?:זה|הוא|היא|ה[א-ת]+|קצת|עדיין) )*[א-ת]+ (?:מדי|מידי|מדאי)(?![א-ת])',
  'אני (?:רוצה|מעדיף|מעדיפה|צריך|צריכה) ש(?:זה|הוא|היא|ה[א-ת]+)(?![א-ת])',
  '(?:זה|הוא|היא|ה(?:מכתב|מסמך|טקסט|טון|כותרת|פתיחה|סיום|פסקה|הצעה|מדריך|רשימה)(?: ה[א-ת]+)?) (?:צריך|צריכה|חייב|חייבת|אמור|אמורה)(?![א-ת])',
  '[א-ת]{2,}(?: [א-ת]{2,}){0,3} (?:צריך|צריכה|צריכים|צריכות|חייב|חייבת|אמור|אמורה) (?:להיות|להתחיל|להסתיים|לכלול|להופיע|לבוא|לומר)(?![א-ת])',
  'ש(?:יהיה|תהיה|זה יהיה|הוא יהיה|היא תהיה|ה[א-ת]+ י?ת?היה)(?![א-ת])',
  '(?:ת|ל)?(?:העל(?:ה|י|ו)|על(?:ה|י|ו)|הורד|הורידי|הגד(?:ל|ילי)|גדיל[יו]?|הקט(?:ן|יני)|קטין|קטיני|הכפ(?:ל|ילי)|כפיל[יו]?|קבע[יו]?|ק[ו]?בע[יו]?|העבר|העבירי|עביר[יו]?|דח(?:ה|י|ו)|הקד(?:ם|ימי)|קדים|קדימי|עגל[יו]?|מיין|מייני|מספר[יו]?|המש(?:ך|יכי)|משיך|משיכי|השל(?:ם|ימי)|שלים|שלימי|סמן|סמני|הפנ(?:ה|י)|פנה|פני|קרא|קראי)(?![א-ת]) (?:(?:בבקשה|גם|קצת) )*(?:את(?= [^\\d ])|אותו|אותה|אותם|אותן|לזה|לו|לה|זה)(?![א-ת])',
  '(?:ת|ל)?(?:ודה|ודי|הודה|הודי|תנצל[יו]?|התנצל[יו]?|זמין|זמיני|הזמן|הזמיני|ציע|ציעי|הצע|הציעי|בקש|בקשי|ברך|ברכי|אחל|אחלי|בטיח|בטיחי) (?:גם )?(?:לו|לה|להם|להן|אותו|אותה|אותם|על|מה|הנחה|תשובה|סליחה|אישור|פגישה|עזרה|פיצוי|החזר|מהם|ממנו|ממנה)(?![א-ת])',
  '[א-ת0-9:./-]+(?: [א-ת0-9:./-]+){0,2} במקום [א-ת0-9:./-]+(?: [א-ת0-9:./-]+){0,2}[.! ]*$|ה[א-ת]+(?: [א-ת]+)? ה(?:וא|יא|ם|ן) [^,.?!]{1,40}, (?:ו?לא) [^,.?!]{1,40}[.! ]*$',
].join('|')+')','u')

// "Fewer words." and "only one paragraph" change what was written last.
const count='(?:(?:one|two|three|four|five|\\d+|an?|the|any|more) )?(?:(?:last|first|second|third|bullet|long|short|foreign|personal|new|extra) )?'
const brief=new RegExp('^(?:'+[
  '(?:not|not quite) (?:so|that|too|as) (?!(?:fast|sure|easy|bad|well|great|good|much|many|long|i)\\b)[a-z]+[.! ]*$|half (?:as long|as much|the length|of (?:it|that))\\b[^:]*$',
  '(?:no|without|fewer|less|more|another|one more|two more|only|just|max(?:imum)?|at most) '+count+'(?:(?:paragraphs?|sentences?|words?|lines?|pages?|sections?|rows?|columns?)\\b(?! (?:that|for|of|in)\\b)|'+
    '(?:points?|bullets?|headings?|headlines?|titles?|lists?|tables?|emojis?|introduction|intro|conclusion|jargon|slang|abbreviations|exclamation marks?|details|examples?)\\b(?! (?:of|about|for|on|from|that)\\b))',
  '(?:one|two|three|four|five|an?|\\d+) (?:paragraphs?|sentences?|words?|lines?|pages?) (?:only|less|fewer|more|shorter|longer|max(?:imum)?|at most)\\b',
  'an? (?:better|shorter|longer|warmer|different|new|stronger|friendlier|clearer|nicer|catchier|simpler|softer|more [a-z]+|less [a-z]+) (?:opening|title|ending|headline|heading|introduction|intro|conclusion|greeting|closing|subject line|tone|style|first sentence|last sentence)\\b',
  '(?:bigger|smaller|larger) (?:letters?|font|type|text|headings?|title)\\b',
].join('|')+')','iu')
const hebrewCount='(?:(?:שתי|שני|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|\\d+) )?'
const hebrewBrief=new RegExp('^(?:'+[
  '(?:בלי|ללא|פחות|עוד|רק|לא יותר מ-?) ?'+hebrewCount+'ה?(?:(?:פסק(?:ה|ת|אות)|משפט(?:ים)?|מילים|מילה|שור(?:ה|ות)|עמוד(?:ים)?|סעיף|סעיפים)(?![א-ת])(?! (?:ש[א-ת]|של))|'+
    '(?:נקודות|כותר(?:ת|ות)|רשימ(?:ה|ות)|טבל(?:ה|אות)|מבוא|סיכום|קיצורים|סימני קריאה|פרטים|דוגמ(?:ה|אות))(?![א-ת])(?! (?:של|על|ל|מ|ש)))',
  '(?:פתיחה|כותרת|סיום|סיומת|פנייה|טון|ניסוח|סגנון|חתימה|משפט פתיחה) (?:[א-ת]+ )?(?:יותר|אחר|אחרת|חדשה?)(?: [א-ת]+)?(?![א-ת])',
  'לא (?:כל כך|עד כדי כך|יותר מדי) (?![א-ת]+(?:תי|נו)(?![א-ת]))[א-ת]+[.! ]*$',
].join('|')+')','u')

// A Hebrew copy "of this memo" or "a shorter version" is the selected document
// in another form. "The previous version" exists already.
const made='(?:letter|document|text|memo|report|proposal|guide|draft|message|invitation|note|summary|story|speech|e-?mail|file)'
const hebrewMade='(?:מכתב|מסמך|טקסט|מזכר|דו"?ח|הצעה|מדריך|טיוטה|הודעה|הזמנה|סיכום|סיפור|נאום|מייל|קובץ)'
const own='(?:it\\b|this\\b|that\\b|the '+made+'\\b)',hebrewOwn='(?:ה'+hebrewMade+'|זה|זאת)(?![א-ת])'
const otherForm=new RegExp('^(?:create|make|prepare|write|give|produce|generate|draft|do|get|show|send|i(?:\'d)? (?:want|need|would like|like)|we need)\\b (?:(?:me|us) )?(?:an?|another|one|the)\\b(?: (?!(?:previous|earlier|last|old|older|original|first|current|latest)\\b)[\\p{L}-]+){0,4}? (?:'+
  '(?:version|variant|translation)\\b(?! (?:control|history|number)\\b| of (?!'+own+'))|(?:copy|rewrite) of '+own+')|'+
  '^ו?(?:הכ(?:ן|יני|ינו)|תכין|תכיני|להכין|ת?צור|תיצור|צרי|ליצור|ת?כתוב|כתבי|תכתבי|לכתוב|ת?תן|תני|תנו|תיתן|לתת|ת?עשה|עשי|תעשי|לעשות|הפק|תפיק|שלח|תשלח)(?![א-ת]) (?:(?:לי|לנו) )?(?:'+
  '(?:(?:גרס|גירס)[הא](?![א-ת])|(?:נוסח|ניסוח) (?:[א-ת]+ ){0,2}(?:יותר|אחר|חלופי)(?![א-ת]))(?!.{0,40} של (?!'+hebrewOwn+'))|(?:עותק|העתק|תרגום)(?![א-ת]).{0,40} של '+hebrewOwn+')','iu')
// "A summary of this letter" is something new, but it needs that letter.
const selected='(?:letter|document|text|memo|report|proposal|draft|guide|message)',hebrewSelected='(?:מכתב|מסמך|טקסט|מזכר|דו"?ח|הצעה|טיוטה|מדריך|הודעה)'
const material=new RegExp('\\b(?:(?:this|that) '+selected+'|the '+selected+'(?! (?:of|about|from|by|to|that|which|who|i|we|he|she|they)\\b)|(?:of|from|on|about|to|in|using|with) (?:it|this|that)(?=\\s*(?:[.,;!?]|$)))|'+
  '(?<![א-ת])(?:(?:ש?[במל]|מה|ה)'+hebrewSelected+' (?:הזה|הזאת|הזו)|(?:של|על|לפי|מתוך|לגבי|בעקבות) ה'+hebrewSelected+'(?! (?:של|על|מ|ש))|מה'+hebrewSelected+'|ממנו|ממנה|(?:על|של|לפי) זה)(?![א-ת])','iu')

// "My name is Noa Levi." belongs into the letter. "Recommend a film" does not.
const asks=/^(?:convert|calculate|compute|find|search|look up|help|remember|remind|imagine|think|play|open|send|call|check|solve|answer|read|learn|show|give|get|buy|cook|bake|play)\b|^(?:ת|ל)?(?:המר|מיר|חשב|מצא|חפש|עזור|זכור|זכיר|דמיין|שלח|בדוק|פתור|ענה|קרא|מד|ראה)[יו]?(?![א-ת])/iu
/** It asks for nothing. It only says something. */
export function onlyStates(text:string){
  const parts=clauses(text)
  return !!parts.length&&!/[!?]\s*$/u.test(text)&&parts.every(part=>{
    const request=part.replace(asking,'').replace(opening,'')
    return request===part&&!question.test(part)&&!telling.test(part)&&!asks.test(part)&&wanted(part)===undefined
  })
}
/** A few words that change what was written last, such as "not so formal". */
export const briefChange=(text:string)=>{
  const parts=clauses(text).filter(part=>!praise.test(part)).map(part=>part.replace(/,? (?:please|בבקשה)[.! ]*$/iu,''))
  return !!parts.length&&parts.length<3&&!/\?/u.test(text)&&parts.every(part=>brief.test(part)||hebrewBrief.test(part)||documentChange(part))
}
/** A request for a new text about the selected document, without the words that refer to it. */
export function aboutDocument(text:string){
  for(const clause of clauses(text)){
    const thing=wanted(clause.replace(asking,'').replace(opening,''))
    if(thing!==undefined&&!existing.test(thing)&&material.test(clause))return normalized(text).replace(material,'')
  }
}
// A paragraph or a title becomes part of the selected document.
const piece=/\b(?:paragraph|sentence|title|heading|headline|section|opening|ending|intro(?:duction)?|conclusion|subject line|greeting|closing|sign-?off|signature|bullet|footnote|line)\b|(?<![א-ת])ה?(?:פסק(?:ה|ת)|משפט|כותרת|סעיף|פתיח(?:ה|ת)|סיום|שור(?:ה|ת)|חתימה)(?![א-ת])/u
const into=new RegExp('\\b(?:to|in|into|at) (?:.{0,30} of )?(?:the|this|my) '+made+'\\b|(?<![א-ת])(?:ל|ב|לתוך ה|בתוך ה|בסוף ה|בתחילת ה)'+hebrewMade+'(?![א-ת])','iu')

// "Make the app" asks for the program that the document describes.
const program=/^(?:make|write|code) (?:the|this|that|my|our) (?:[a-z-]+ )?(?:app|application|website|web ?page|site|program|tool|script|game|software|dashboard|tracker|calculator|bot)(?=[.!? ]*$| (?:for|that|which|with|now|please|based|from|using)\b)|^(?:ת?עשה|תעשי|עשי|ת?כתוב|תכתבי|כתבי) את ה?(?:אפליקצי(?:ה|ית)|אתר|תוכנה|סקריפט|כלי|משחק|תוכנית)(?=[.!? ]*$| (?:ש|ל|עם|על|לפי|עכשיו))/u
// "Keep it up!", "I like it", "much better" and "that should do" change nothing.
const comparative='(?:short|long|warm|soft|simpl|clear|friendli|nic|kind|strong|light|strict)er'
const praise=new RegExp('^(?:'+[
  '(?:keep|leave) (?:it|this|that)(?: (?:up|going|alone|like (?:this|that)|(?:this|that) way|as (?:it )?is))?',
  '(?:i|we) (?:really |actually |do |quite |just )?(?:like|love) (?:it|this|that|the (?:[a-z]+ )?(?!'+comparative+'\\b)[a-z]+)(?: (?:a lot|very much|so much|better|now|already|like this|this way|as it is|the way it is))*',
  '(?:it|this|that) (?:should|will) (?:do(?: it)?|work|help|suffice|be (?:fine|ok|okay|good|enough|all right|alright))(?: (?:for (?:me|us|now|him|her|them)|now))*',
  '(?:(?:so|that is|that\'s|this is|it is|it\'s|now it is|now it\'s) )*(?:much|far|a lot|way) (?:better|'+comparative+'(?= (?:now|already|than before)))(?: (?:now|already|than before|this way))*',
  '(?:(?:it|this|that)(?:\'s| is| looks| sounds| reads) |looks |sounds )(?:very |really |just |absolutely )?(?:good|great|fine|perfect|excellent|wonderful|lovely)(?: (?:to me|now|already|as it is))*',
  '(?:(?:זה|הוא|היא|עכשיו|כבר) )*(?:(?:הרבה|קצת|כבר|ממש) )*(?:יותר טובה?|טובה? יותר)(?: (?:עכשיו|ככה|כך|מקודם))*',
  '(?:זה|הוא|היא) (?:צריך|צריכה|אמור|אמורה) (?:להספיק|לעזור|לעבוד|להיות (?:בסדר|מספיק))',
  '(?:(?:זה|הוא|היא|המכתב|המסמך) )?(?:(?:נראה|נראית|נשמע|נשמעת|יצא|יצאה) )?(?:(?:לי|ממש|מאוד|פשוט) )*(?:טובה?|מצוין|מצוינת|מעולה|נהדרת?|מושלם|מושלמת|יפה|בסדר|אחלה)(?: (?:לי|מאוד|ככה|כך|עכשיו))*',
].join('|')+')(?:,? (?:thanks|thank you|תודה)(?: (?:so much|a lot|רבה))?)?[.! ]*$','u')
const again=/^(?:try (?:it )?again|once more|again|another try|נס(?:ה|י) שוב|עוד פעם|שוב)[\s,.:–-]+(?:but |this time |אבל |הפעם )*/iu

// "Keep the letter as it is and just note my number."
const untouched=new RegExp('\\b(?:leave|keep) (?:the|this|my|our) (?:(?:whole|entire|rest of the) )?'+made+' (?:alone|unchanged|the same|as (?:it )?is|like (?:this|that)|how it is)\\b|(?<![א-ת])(?:להשאיר|תשאיר[יו]?|השאר|השאיר[יו]) את ה'+hebrewMade+' (?:ככה|כך|כמו ש|כפי ש|בלי שינוי|ללא שינוי)|(?<![א-ת])(?:בלי לגעת|אל תיגע[יו]?|לא לגעת) ב'+hebrewMade,'iu')
export function documentChange(text:string){
  if(untouched.test(normalized(text)))return false
  if(/^(?:delete|remove|מחק|תמחק) (?:it|this|that|אותו|אותה|את זה)[.! ]*$/iu.test(normalized(text)))return false
  // A pasted text may contain such a sentence too. The request itself comes
  // before or after it.
  const parts=clauses(text)
  if(parts.length&&supplied.test(parts[0].replace(asking,'')))return false
  let fresh=false // "Write a letter to the bank. Keep it short." describes the new letter.
  return (parts.length>5?[...parts.slice(0,2),parts.at(-1)!]:parts).some(clause=>{
    const asked=clause.replace(asking,''),request=asked.replace(opening,'').replace(again,'')
    // "Too long?" asks for an opinion. "Can you make it shorter?" does not.
    if(question.test(request)||supplied.test(request)||program.test(request)||praise.test(request)||asked===clause&&/\?$/u.test(clause))return false
    if(fresh&&!into.test(request))return false
    if(change.test(request)||hebrewChange.test(request)||asksForReaders(clause)||otherForm.test(request)&&!named.test(request))return true
    const thing=wanted(request)
    fresh||=!!thing&&!existing.test(thing)&&!piece.test(thing)&&(asksForText(thing)||named.test(thing))
    return false
  })
}

// "Explain it for children." next to a document asks for that document in other words.
// "Explain it to me", also "like I'm five", asks for an answer in the chat.
const readers='(?:kids?|child|children|toddlers?|teens?|teenagers?|youngsters?|pupils?|students?|(?:\\w+[- ])?graders?|(?:\\w+[- ]){1,3}olds?|(?:\\w+ )?grade|class|beginners?|seniors?|elderly|pensioners?|grown-?ups?|adults?|parents?|grandparents?|patients?|tenants?|residents?|neighbou?rs?|tourists?|visitors?|guests?|customers?|clients?|employees?|newcomers?|immigrants?|(?:non-?|non )experts?|lay ?(?:people|persons?)|people|anyone|anybody|everyone|everybody)'
const hebrewReaders='(?:ילד(?:ים|ה|ות|י)?|נוער|בני[- ]נוער|מתבגרים|נערים|תלמיד(?:ים|ות|י)?|סטודנטים|כית(?:ה|ת|ות)|גן|גיל(?:אי)?|בן|בת|בני|מתחילים|מבוגרים|קשישים|זקנים|פנסיונרים|אזרחים ותיקים|הורים|מטופלים|דיירים|שכנים|תיירים|מבקרים|אורחים|לקוחות|עובדים|עולים|אנשים|כולם|כל אחד|מי שלא)'
const toReaders='(?:(?:כך |ככה |באופן |בצורה )?ש(?:גם )?|(?:עבור|בשביל|בשפה של|ברמה של|לרמה של) |ל)ה?'+hebrewReaders+'(?![א-ת])'
const groupOf='(?:,? (?:(?:ב(?:כית(?:ה|ת)|גיל|גן)|בני|בן|בת|בין|עד|של) .{1,16}|ה?(?:קטנים|צעירים|גדולים)|שלי|שלנו))*'
const forReaders=new RegExp('^(?:explain|describe|present|phrase|put|word|say|tell|teach|adapt|tailor|adjust|rewrite|reword|rephrase|write|make|simplify|turn)\\b (?:(?:all of )?(?:it|this|that)|the (?:(?:whole|entire) )?'+made+')\\b(?: [\\p{L}\'-]+){0,7}? (?:for|to|so|that|at)(?: [\\p{L}\\d\'-]+){0,4}? '+readers+'(?![\\p{L}])|'+
  '^(?:for|now for|the same for) (?:(?:the|my|our|small|little|young|older|school|a) )*'+readers+'(?: (?:in|aged|of|from) .{1,20})?[.! ]*$|'+
  '^ו?(?:ת|ל|ני)?(?:הסבר|הסבירי|הסבירו|הסביר|סביר|סבירי|סבירו|תאר|תארי|תתאר|הצג|הציגי|הציג|ציג|ציגי|התאם|התאימי|התאים|תאים|תאימי|נסח|נסחי|כתוב|כתבי|עשה|עשי|עשות|פשט|פשטי|ספר|ספרי)(?![א-ת]) (?:(?:את )?(?:זה|זאת|אותו|אותה)|את ה'+hebrewMade+'(?: הזה| הזאת| הזו)?)(?: [א-ת\'"-]+){0,5}? '+toReaders+'|'+
  '^ו?(?:ת|ל|ני)?(?:הסבר|הסבירי|הסבירו|הסביר|סביר|סבירי|סבירו|התאם|התאימי|התאים|תאים|תאימי|פשט|פשטי)(?![א-ת]) (?:(?:בפשטות|פשוט|במילים פשוטות|גם) )?'+toReaders+groupOf+'[.! ]*$|'+
  '^(?:ו?עכשיו )?(?:ל|בשביל |עבור )ה?'+hebrewReaders+groupOf+'[.! ]*$','iu')
const forMe=/\b(?:to|for) (?:me|us|myself)\b|\b(?:like|as if|as though) i\b|\bi(?:'m| am)\b|^(?:i|we)\b(?!.*\byou\b)|(?<![א-ת])(?:לי|לנו|כאילו|כמו ל[א-ת]+)(?![א-ת])|^(?:אני|אנחנו|הייתי)(?![א-ת])(?!.* שת[א-ת]{2})/iu
const asksForReaders=(clause:string)=>{
  const request=clause.replace(asking,'').replace(opening,'').replace(/,? (?:please|בבקשה)[.! ]*$/iu,'')
  return forReaders.test(request)&&!forMe.test(clause.replace(opening,''))&&!question.test(request)
}
/** The request wants the selected document for other readers, such as children. */
export const otherReaders=(text:string):'children'|'others'|undefined=>{
  const part=clauses(text).find(asksForReaders)
  return part===undefined?undefined:/(?<!\p{L})(?:kids?|child|children|toddlers?|pupils?|graders?|grade|year[- ]olds?|(?:ש|ל)?(?:גם )?ה?(?:ילד(?:ים|ה|ות|י)?|תלמידים|כית(?:ה|ת)|גן))(?!\p{L})/iu.test(part)?'children':'others'
}

// "Give it a better title" changes only the title. "Add a title to every
// section" is about headings.
const titleAlone=new RegExp('^(?:(?:give|write|make|create|add|use|choose|pick|put)(?: (?:it|this|that|the [a-z]+))? (?:(?:an?|another|one) )?(?:[a-z-]+,? ){0,3}(?:title|headline)\\b(?! (?:to|for|above|before|in) (?:each|every|all)\\b)|'+
  '(?:change|improve|shorten|simplify|rewrite|reword|rephrase|fix|update|replace|make) (?:the|its|this|that) (?:title|headline)\\b|(?:rename|retitle|entitle) |call it )|'+
  '^ו?(?:(?:תן|תני|תנו|ת[יו]תן|לתת|שים|שימי|תשים|תשימי|הוסף|הוסיפי|תוסיף|תוסיפי|כתוב|כתבי|תכתוב|תכתבי|בחר|בחרי|תבחר|תבחרי)(?: (?:לו|לה|לזה|ל[א-ת]+))? כותרת(?! (?:ל?כל|לפני|משנה))(?![א-ת])|'+
  '(?:שנה|שני|שנו|תשנה|תשני|לשנות|שפר|שפרי|תשפר|תשפרי|לשפר|החלף|החליפי|תחליף|תחליפי|להחליף|קצר|קצרי|תקצר|תקצרי|נסח|נסחי|תנסח|תנסחי|עדכן|תעדכן|תקן|תתקן)(?: (?:לו|לה|לי))? את ה?כותרת(?![א-ת])|'+
  '(?:קרא|קראי|תקרא|תקראי) (?:לו|לה|לזה|ל(?:מסמך|מכתב|טקסט)) )','u')
// "Write it 100 times" asks for a repetition.
export const asksRepetition=(text:string)=>/\btimes\b|\brepeat|פעמים|חזור על|תחזור על/iu.test(text)
const titled=/\b(?:titles?|headlines?|rename|retitle|entitle|call it)\b|(?<![א-ת])[והבלכ]{0,2}כותר(?:ת|ות)(?![א-ת])|(?:קרא|קראי|תקרא|תקראי) (?:לו|לה|לזה|למסמך|למכתב)(?![א-ת])/u
/** Whether a change is about the title. 'only' means that the text stays as it is. */
export function titleChange(text:string):'only'|'also'|undefined{
  const parts=clauses(text).map(part=>part.replace(asking,'')),alone=(part:string)=>titleAlone.test(part)
  if(parts.some(alone)&&parts.every(part=>alone(part)||!documentChange(part)))return 'only'
  return titled.test(normalized(text))?'also':undefined
}
// "Turn it into a poem" makes another kind of text, and that needs its own title.
const otherKind=/\b(?:turn|convert|transform|change|rewrite) (?:it|this|that|the [a-z]+) (?:in)?to an? |\bmake (?:it|this|that) an? (?!(?:bit|little|lot|touch|tad|more|less)\b)|\b(?:make|change) (?:it|this|the (?:topic|subject)) (?:about|to)\b|\binstead\b|(?<![א-ת])(?:הפוך|הפכי|תהפוך|תהפכי|להפוך) (?:את [א-ת]+|אותו|אותה) ל(?!.*(?:יותר|פחות))|(?<![א-ת])(?:במקום|ה?נושא)(?![א-ת])/u
export const keepsTitle=(text:string)=>!titleChange(text)&&!otherKind.test(normalized(text))

// A request to shorten the whole document, not one part of it.
const shorter=/\b(?:shorter|shorten|condense|trim|tighten|halve|briefer|too long|more concise|in half|half (?:as long|the length)|cut (?:it|this|that|the (?:letter|document|text|memo|report|proposal|guide|draft|message|speech))|boil)\b|(?<![א-ת])(?:ת|ל)?(?:קצר|קצרי|קצרו|צמצם|צמצמי|צמצמו|תמצת|תמצתי)(?![א-ת])|(?<![א-ת])(?:יותר קצרה?|קצרה? יותר|(?:ארוך|ארוכה) (?:מדי|מידי|מדאי)|בחצי|לחצי)(?![א-ת])/u
const pieces=/\b(?:paragraph|sentence|section|opening|ending|intro(?:duction)?|conclusion|greeting|closing|signature|line|list|table|part)s?\b|(?<![א-ת])ה?(?:פסק(?:ה|ת|אות)|משפט(?:ים)?|סעי(?:ף|פים)|פתיח(?:ה|ת)|סיום|שור(?:ה|ת|ות)|חתימה|רשימה|טבלה|מבוא|חלק)(?![א-ת])/u
export const wantsShorter=(text:string)=>shorter.test(normalized(text))&&!pieces.test(normalized(text))&&!titleChange(text)
const adding=/^(?:add|include|insert|append|mention|incorporate)\b|^ו?(?:הוסף|הוסיפי|הוסיפו|תוסיף|תוסיפי|תוסיפו|להוסיף|הכנס|הכניסי|תכניס|תכניסי|להכניס|ציין|צייני|ציינו|תציין|תצייני|לציין|הזכר|הזכירי|תזכיר|תזכירי|להזכיר)(?![א-ת])/u
export const addsContent=(text:string)=>clauses(text).some(part=>adding.test(part.replace(asking,'')))
const onePart=/\b(?:first|second|third|fourth|fifth|last|next|opening|closing|middle|final) (?:sentence|line|paragraph|part|section)\b|\bthe (?:greeting|salutation|opening|beginning|start|intro(?:duction)?|conclusion|ending|closing|sign-?off)\b|(?<![א-ת])ה(?:משפט|שורה|פי?סקה|חלק|סעיף) ה(?:ראשו(?:ן|נה)|שניי?ה?|שלישית?|רביעית?|אחרו(?:ן|נה)|באה?)(?![א-ת])|(?<![א-ת])ה(?:פתיחה|סיום|התחלה|פנייה)(?![א-ת])/u
// "… and leave the rest as it is.", "… nothing else.", "… ואת השאר תשאירי."
const restStays=/(?:,? ?(?:but|and))? ?(?:please )?(?:(?:keep|leave) (?:all )?(?:the (?:rest|others?|other [a-z]+|letter|text|message|document)|everything else|it)(?: (?:of (?:it|the [a-z]+)|exactly|just|unchanged|untouched|alone|the same|as (?:it|they) (?:is|are|was|were)|as is))*|(?:do not|don['’]t|without) (?:chang(?:e|ing)|touch(?:ing)?) (?:anything else|the rest)|(?:everything else|(?:all )?the rest) (?:stays|remains|should (?:stay|remain)|is (?:fine|good))(?: (?:the same|as (?:it )?is|unchanged))?|nothing else)(?![a-z])/gu
const restStaysHebrew=/,? ?(?<![א-ת])ו?(?:(?:תשאירי?|השאירי|השאר) (?:את )?(?:כל )?(?:השאר|המכתב|הטקסט|ההודעה|המסמך)|(?:את )?(?:כל )?השאר (?:תשאירי?|אל תשנ[הי]|יישאר|נשאר|טוב|בסדר)|(?:בלי לשנות|אל תשנ[הי]|לא לשנות) (?:שום דבר אחר|(?:את )?(?:כל )?השאר))(?: כמו ש(?:הוא|היא|היה|זה)| כפי שהוא| ללא שינוי| בלי שינוי)?(?![א-ת])/gu
const removes=/\b(?:remove|delete|drop|omit|erase|cut|take out|without|keep|leave)\b|(?<![א-ת])ו?(?:בלי|ללא|ל?ה(?:שאיר|סיר|וריד)|ת(?:שאיר|מחק|סיר|וריד)[יו]?|מחק[יו]?|השאר|השאירי|הסר|הסירי|הורד)(?![א-ת])/u
const only=/\b(?:only|just)\b|(?<![א-ת])רק(?![א-ת])/u,changes=/\b(?:change|rewrite|reword|rephrase|redo|make|fix|improve|correct|edit|polish|soften|adjust|shorten|expand|simplify)\b|(?<![א-ת])ו?(?:ת?שנ[הי]|ת?נסחי?|ת?עש[הי]|ת?קצרי?|ת?תקני?|ת?שפרי?|ת?רככי?)(?![א-ת])/u
const more=/\b(?:everything|all|the rest|whole|entire|except|apart from|from|after|before|until|others?)\b|(?<![א-ת])ו?(?:הכו?ל|כל|השאר|שאר|חוץ מ[א-ת]*|מלבד|אחרי|לפני|עד|החל מ[א-ת]*)(?![א-ת])/u
/** "Rewrite the second sentence." and "Change only the greeting." Just this part is to change, so the rest of the text has to stay. */
export function changesPart(text:string){
  const said=clauses(normalized(text).replace(restStays,' ').replace(restStaysHebrew,' ')).filter(part=>/\p{L}/u.test(part))
  return !!said.length&&said.every(part=>onePart.test(part)&&!removes.test(part)&&!more.test(part)&&(!only.test(part)||changes.test(part)))
}
// A request that names only the style or the length changes no facts. Every word
// has to be known here, so "make it four lessons" and "fix the total" are not.
const styleWords=new Set(('make keep write rewrite reword rephrase revise redo edit improve polish proofread shorten condense trim tighten simplify soften cut lengthen expand extend elaborate change adjust turn give use sound sounds read reads fix correct format reformat translate restructure split break '+
  'it its this that these those them the a an you i we me us is are be was should could can would let try want need like please thanks thank ok now and also but or so than as of to in into for with without by on at from not no any all every each some '+
  'bit little lot much more less very too slightly somewhat far way even still just only really quite rather again overall enough again half '+
  'letter document text memo report proposal note message email mail speech invitation guide list summary article story post draft version copy paragraph paragraphs sentence sentences section sections title titles heading headings headline opening ending introduction intro conclusion closing greeting beginning start end middle part parts whole thing everything '+
  'tone style voice wording words word language english hebrew terms length bullet bullets points typo typos grammar spelling punctuation commas '+
  'short shorter long longer brief briefer concise compact tight tighter simple simpler plain easy easier clear clearer friendly friendlier warm warmer kind kinder nice nicer polite politer formal informal casual personal professional businesslike neutral serious funny funnier humorous witty light lighter lively upbeat cheerful happy happier positive negative strict stricter firm firmer strong stronger soft softer gentle gentler calm calmer direct natural human modern elegant respectful confident persuasive convincing emotional dramatic detailed readable smooth smoother better stiff harsh cold dry boring pushy corporate robotic academic technical official generic '+
  'child children kid kids adults reader readers beginners people everyone page up down essentials basics').split(' '))
const hebrewStyle=new Set(('מכתב מסמך טקסט מזכר דוח הצעה מדריך נאום הזמנה הודעה מייל סיכום סיפור טיוטה גרסה נוסח פסקה פסקאות משפט משפטים סעיף סעיפים כותרת כותרות פתיחה סיום מבוא סוף התחלה טון סגנון ניסוח שפה מילים עברית אנגלית אורך נקודות רשימה כתיב דקדוק פיסוק הקלדה '+
  'קצר קצרה קצרים קצרות ארוך ארוכה ארוכים תמציתי תמציתית פשוט פשוטה פשוטים פשוטות ברור ברורה קל קלה קלות ידידותי ידידותית חם חמה נעים נעימה נחמד נחמדה מנומס מנומסת אדיב אדיבה רשמי רשמית אישי אישית מקצועי מקצועית עסקי רציני רצינית מצחיק מצחיקה הומוריסטי הומור קליל קלילה שמח שמחה חגיגי חגיגית חיובי חיובית נוקשה תקיף תקיפה חזק חזקה רך רכה עדין עדינה רגוע רגועה ישיר ישירה טבעי טבעית מודרני מכובד מכובדת משכנע משכנעת מרגש מרגשת מפורט מפורטת טוב טובה קר קרה יבש יבשה משעמם '+
  'זה זו זאת הוא היא כל ילדים ילד מבוגרים קוראים כולם חצי מחצית צורה אופן עיקר תמצית').split(' '))
const hebrewStyleVerbs=new Set(('את אותו אותה אותם לי לנו לו לה של שלי שלנו כולו כולה יותר פחות קצת טיפה מעט הרבה מאוד מדי מידי עוד גם רק שוב מחדש אבל או כמו בלי עם על לא אל כך ככה עכשיו בבקשה תודה צריך צריכה אפשר תוכל תוכלי רוצה אני יהיה תהיה שיהיה שתהיה להיות נשמע יישמע שיישמע תשאיר השאר להשאיר '+
  'קצר קצרי תקצר תקצרי לקצר צמצם תצמצם לצמצם תמצת תתמצת לתמצת פשט תפשט לפשט רכך תרכך לרכך נסח נסחי תנסח תנסחי לנסח שכתב תשכתב לשכתב כתוב כתבי תכתוב תכתבי לכתוב שנה שני תשנה תשני לשנות עשה עשי תעשה תעשי לעשות הפוך הפכי תהפוך תהפכי להפוך ערוך ערכי תערוך תערכי לערוך שפר שפרי תשפר תשפרי לשפר תרגם תרגמי תתרגם תתרגמי לתרגם הארך האריכי להאריך הרחב תרחיב להרחיב השתמש תשתמש תן תני תתן תתני').split(' '))
export function onlyStyle(text:string){
  const words=normalized(text).replace(/\b(?:one|two|three|a single) (?=(?:page|paragraph|sentence)s?\b)/gu,'').match(/[\p{L}\p{N}'"]+/gu)??[]
  return words.length>0&&words.every(word=>styleWords.has(word)||hebrewStyleVerbs.has(word)||hebrewStyle.has(word)||
    [1,2].some(size=>/^[והבלכמש]+$/u.test(word.slice(0,size))&&hebrewStyle.has(word.slice(size))))
}

// "Raise the rent to 4,500", "Say that I will call", "Remove the discount": one
// point changes and the rest stays. Any other request may replace the whole
// text, as a translation or "Write it as if you were a pirate" does.
const whole='(?:tone|style|language|topic|subject|theme|format|text|letter|document|whole|entire|wording|voice|mood|perspective|genre|content|story|formal|jargon)\\b'
const hebrewWhole='(?:טון|סגנון|שפה|נושא|טקסט|מכתב|מסמך|ניסוח|פורמט|תוכן|כל|כול|סיפור|אווירה)(?![א-ת])'
const point=new RegExp('^(?:'+[
  '(?:raise|lower|increase|decrease|reduce|set|change|update|move|postpone|delay|reschedule|shift|adjust|push|bring) (?:the|my|our|his|her|their|your) (?!(?:[a-z]+ )?'+whole+').{1,80}?\\b(?:to|until|till|by) \\S',
  '(?:say|state|mention|note|add|write|include|stress|emphasi[sz]e|(?:tell|remind|inform) \\p{L}+|let \\p{L}+ know) (?:also )?that (?!(?:in|again|more|less|with|like|as|to|for|part|way|one|differently|better)\\b)\\S+ \\S',
  '(?:remove|delete|drop|omit|erase|take out) (?:the|my|our|his|her|their) (?!(?:[a-z]+ )?'+whole+')',
  'ו?(?:ת?שנה|שני|תשני|העלה|העלי|תעל[הי]|הורד|הורידי|תוריד|תורידי|ת?קבע|קבעי|תקבעי|ת?דחה|דחי|תדחי|הזז|תזיז|תזיזי|הקדם|תקדים|תקדימי|העבר|תעביר|תעבירי|ת?עדכן|עדכני|תעדכני|הגדל|תגדיל|הקטן|תקטין) את (?!ה?'+hebrewWhole+').{1,80}? ל-?[\\p{L}\\d]',
  // A discount changes the price and not the rest of an offer.
  '(?:give|offer|grant|allow) \\S+(?: \\S+){0,3} (?:an? )?(?:(?:extra )?discount|\\S+ (?:%|percent) (?:off|discount)|\\d\\S*% (?:off|discount))\\b',
  hebrewDiscount,
  'ו?(?:תגיד[יו]?|אמור|אמרי|תאמר|תאמרי|ציין|צייני|תציין|תצייני|הזכר|תזכיר|תזכירי|הדגש|תדגיש|תדגישי)(?: (?:לו|לה|להם|להן|גם))* ש(?!וב(?![א-ת]))[א-ת]',
  'ו?(?:ת?כתוב|כתבי|תכתבי|הוסף|הוסיפי|תוסיף|תוסיפי)(?: (?:לו|לה|להם|להן|גם))* ש(?:אני|אנחנו|אנו|הוא|היא|הם|הן|זה|זו|זאת|לא|אין|יש|כבר|ה[א-ת]{2,})(?![א-ת])',
  'ו?(?:ת?מחק|מחקי|תמחקי|הסר|הסירי|תסיר|תסירי|השמט|תשמיט) את (?!ה?'+hebrewWhole+')[א-ת]',
].join('|')+')','iu')
/** A change of one point, after which most of the text has to be the same. */
export const changesPoint=(text:string)=>{
  const parts=clauses(text).map(part=>part.replace(asking,'')).filter(part=>!thanks.test(part))
  return !!parts.length&&parts.every(part=>point.test(part))
}

/** The request adds something and changes nothing else. */
export const onlyAdds=(text:string)=>{const parts=clauses(text);return !!parts.length&&parts.every(part=>adding.test(part.replace(asking,'')))}
// What is left of "Thanks a lot!" and "תודה רבה".
const thanks=/^(?:a lot|(?:so |very )?much|רבה)(?: (?:for (?:this|that|it|your help|everything)|לך|על הכו?ל|על העזרה))?[.! ]*$/u
/** "Thanks!" or "Great." and nothing else. */
export const onlyPolite=(text:string)=>clauses(text).every(part=>thanks.test(part))
/** "I like it." or "Much better, thanks!" and nothing else. */
export const onlyPraise=(text:string)=>clauses(text).every(part=>thanks.test(part)||praise.test(part))
