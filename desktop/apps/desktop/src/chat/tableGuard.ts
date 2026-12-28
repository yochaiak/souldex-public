// Guards what a model writes about an attached table. A number has to stand in the row that the sentence
// names, or be what the program itself calculates for exactly the rows the sentence speaks of. What does
// not pass is left out, and the person reads that it was left out.
import type {Locale,Message} from './kinds'
import {withoutTail} from './dataDigits'
import {ownTextTurn} from './ownText'
import type {Turn} from './pantheon'
import {add,compare,divide,exact,footLines,footTitle,isTable,minus,readTables,round,times,titleOf,type Exact,type Row,type Table} from './tableRead'
import {addable,amounts,cameIn,cellText,flows,mainAmount,mainDate,parties,party,payment,rowName,shapeOf,states,tidy,wentOut,words,type Field,type Shape} from './tableWords'
import {numberWords,plainKeys,re,tableNouns,tokens,type Condition,type Part,type Span,type Token} from './tableQuestion'
import {average,choose,edge,equals,footTotal,groups,lastBalance,moves,rules,sameName,total,Trouble,twice,written} from './tableFigures'
import {answerPart,checkLines,checkText,examples,many,place,readMessages,tableSource} from './tableTurn'

/** parts: "in March and May" is not April. */
/** due: days in the column of the due dates. */
type Time=Span&{parts?:Span[],due?:boolean}
type Scope={names:Map<number,{field:Field,values:string[]}>,paid?:boolean,
  /** Money that went out or came in, where the table has both with a sign. */
  side?:'out'|'in',time?:Time,rows?:number[],
  /** The rows of a request like "the invoices over 500" or "everything except Bezeq". key: its conditions. */
  among?:{key:string,ids:Set<number>}}
type Figures={rows:Row[],sums:{field:Field,sum:Exact,average?:Exact,digits:number,max?:Exact,min?:Exact}[],cells:Exact[],distinct:Map<number,number>,months:number}
const nothing:Scope={names:new Map()}
const size=(x:Exact):Exact=>x.units<0n?{units:-x.units,scale:x.scale}:x
const isInteger=(x:Exact)=>x.units%10n**BigInt(x.scale)===0n
const integer=(x:Exact)=>isInteger(x)?Number(x.units/10n**BigInt(x.scale)):undefined

const paidWord=re('paid|settled|cleared','(?:כבר )?(?:שול[מם](?:ה|ו)?|שילמ(?:נו|תי|ו|ה|ת|תם)|שילם|נפרע(?:ו|ה)?|משולמ?ם?(?:ות|ים|ת)?)')
const toPay='(?:left|remaining|remains?|still|have|has|need|needs) to (?:pay|be paid)|(?:will|shall|must|should)(?: still| now)?(?: (?:have|need) to)? (?:pay|be paid)',toPayHe='(?:יש|עוד|עדיין)(?: (?:לנו|לי|לכם|לך|עוד|עדיין|יש|צריך|צריכים|אנחנו|אני))* לשלם|(?:צרי[כך](?:ים|ה|ות)?|נצטרך|עלינו|עליי|עליכם|עליך) (?:עוד |עדיין )?לשלם'
const unpaidWord=re("(?:(?:is|are|was|were|has|have|had|been|be|still|yet) )*not (?:(?:yet|been|be|fully|already|marked|recorded|listed|registered|shown|as) )*(?:paid|settled)(?: yet)?|unpaid|unsettled|open|outstanding|overdue|pending|ow(?:e|es|ed|ing)|due|"+toPay+"|to be paid|awaiting payment|debts?",
  '(?:עוד |עדיין )?(?:לא|טרם|אינ[םןוה]|אינם|אינן) (?:עוד |עדיין |כבר )?(?:שול[מם](?:ה|ו)?|שילמ(?:נו|תי|ו|ה|ת|תם)|שילם|נפרע(?:ו|ה)?|משולמ?ם?(?:ות|ים|ת)?)|פתוח(?:ה|ים|ות)?|חייב(?:ים|ת|ות|נו)?|(?:נשאר|נותר)(?:ו|ה)? (?:לנו |לי |עוד )?לשלם|'+toPayHe+'|חוב(?:ות)?|לתשלום|ממתי[נן](?:ה|ות|ים)?')
const outWord=re('spen[dt]|spending|expenses?|expenditures?|outgoings?|withdrawals?|withdrawn|(?:went|goes?|going|gone|paid|flow(?:s|ed)?) out|paid|most expensive|costliest|outflows?','הוצאנו|הוצאתי|הוצאו|הוציא(?:ה)?|הוצא(?:ה|ות)|יצאו?|משיכ(?:ה|ות)|שילמנו|שילמתי|שולמו?|היקר(?:ה)? ביותר')
const outlay=re('costs?|costing|expenses?','עלות|עלויות|עלה|עלו|עולה|הוצאות|הוצאה')
const inWord=re('incomes?|earn(?:ed|ings)?|received?|deposit(?:s|ed)?|incoming|revenues?|inflows?|(?:came|comes?|coming|got|took|paid|flow(?:s|ed)?) in','נכנסו?|הכנס(?:ה|ות)|הכנסנו|קיבלנו|קיבלתי|התקבלו?|הפקד(?:ה|ות)')
const balanceWord=re('balances?','יתר(?:ה|ת|ות)')
const averageWord=re('averages?|mean|avg|typical(?:ly)?','ממוצע(?:ת|ים|ות)?')
// Words for the largest and the smallest. "The main step", "most likely", "at least" and "the biggest risk" say nothing about amounts.
const noSize='(?! (?:[a-z-]+ )?(?:priorit|risk|potential|saving|opportunit|impact|chance|problem|issue|challenge|question|lever|concern|difference|change|increase|decrease|drop|jump|growth|improvement|benefit|effect|importance|attention|mistake|error))'
const kindNoun='(?:suppliers?|vendors?|customers?|clients?|buyers?|sellers?|payees?|spenders?|costs?|expenses?|expenditures?|spending|categor(?:y|ies)|items?|products?|months?|quarters?|invoices?|orders?|amounts?|[\\u0001\\u0003])'
const noSizeBefore='(?<!(?:סיכון|חיסכון|חסכון|בעיה|פוטנציאל|שאלה|הזדמנות|השפעה|עדיפות|שינוי|עלייה|עליה|ירידה|הבדל|פער|טעות|דבר|צעד) )'
const topWord=re('(?:largest|biggest|highest|greatest|maximum|peak(?:s|ed|ing)?)'+noSize+'|max(?=[.:]? (?:amount|total|value|\\d)|:)|(?:top|main|leading|dominant|best|strongest|busiest)(?= (?:[a-z-]+ )?'+kindNoun+')|most (?:expensive|costly|frequent(?:ly)?|common|often|money)'+
  '|(?<=the )most(?= (?:(?:open|unpaid|paid|outstanding) )?'+kindNoun+'| ?(?:$|[.,;:!?()\\u0001-]|\\d|on|for|with|in|from|at|to|by|and|while|followed))'+
  '|'+noSizeBefore+'ה?(?:גדול|גבוה|יקר|חזק)(?:ה|ים|ות)? ביותר|'+noSizeBefore+'ה?הכי (?:גדול|גבוה|חזק)(?:ה|ים|ות)?|(?<=(?:ספק|לקוח|הוצאה|הוצאות|עלות|קטגוריה|קונה|חודש)\\p{L}{0,3} )ה(?:עיקרי|מוביל|טוב ביותר|הכי טוב)\\p{L}*','הכי (?:הרבה|יקר(?:ה|ים|ות)?)|מקסימום|מקסימלי(?:ת)?|מרבי(?:ת)?|ה(?:גדול|גבוה)(?:ה)?(?= (?:הוא|היא)(?!\\p{L}))')
const lowWord=re('(?:smallest|lowest|(?<!at )least|minimum|fewest|cheapest)'+noSize+'|min(?=[.:]? (?:amount|total|value|\\d)|:)|(?:weakest|slowest|quietest)(?= '+kindNoun+')','הכי (?:קט[ןנ]|נמוכ?ך?|מעט|זול|חלש)(?:ה|ים|ות)?|(?:קט[ןנ]|נמוכ?ך?|זול|חלש)(?:ה|ים|ות)? ביותר|מינימום|מינימלי(?:ת)?|ה(?:קטן|נמוך)(?:ה)?(?= (?:הוא|היא)(?!\\p{L}))')
const sumWord=re('totals?|sums?|altogether|together|combined|overall|in all|add(?:s|ed)? up|amount(?:s|ed)? to|spent|spend|cost','סך|סהכ|סכום|סכומים|ביחד|יחד|בסך|מסתכמ?ם?(?:ת|ים|ות)?|הוצא(?:ה|ות|נו)|עלות|עלו')
// "Due on 20 May" is a due date. "By 31 December", "until March" and "as of today" are all rows up to this day.
const dueWord=/^(?:due|overdue|payable|deadline|ה?(?:פירעון|פרעון)|לתשלום)$/iu,dueLink=/^(?:[:,(–—-]|on|by|in|since|from|until|the|date|is|are|was|were|and|or|has|have|been|ב|מ|ל|עד|ו|יום|מיום|הוא|היא|היה)$/iu
const upTo=/(?<!\p{L})(?:by|until|till|up to|no later than|as of|as at|עד|נכון ל|לא יאוחר מ) (?:(?:the )?end of |סוף )?$/iu
// What somebody owes is the sum of what is open, unless the sentence is about an invoice.
const oweWord=re('ow(?:e|es|ed|ing)|debts?|to (?:be )?pa(?:y|id)','חייב(?:ת|ים|ות)?|חוב(?:ות)?|לשלם')
const everyWord=/^(?:all|of|overall|whole|entire|grand|altogether|every|out|among|כל|מתוך|מ|כולל|הכל|הכול|כולן|כולם|מכלל|כלל)$/iu
const roughly=/^(?:about|around|roughly|approximately|approx|nearly|almost|circa|ca|c|~|≈|כ|בערך|בסביבות|קרוב|כמעט|over|more|than|under|מעל|יותר)$/iu
// Nouns behind a number that say nothing about the rows of the table.
const freeNoun=/^(?:things?|points?|steps?|ways?|tips?|reasons?|options?|questions?|ideas?|examples?|parts?|sections?|suggestions?|recommendations?|sentences?|paragraphs?|minutes?|hours?|days?|weeks?|business|working|years?|דברים|נקודות|שלבים|דרכים|טיפים|סיבות|אפשרויות|שאלות|רעיונות|דוגמאות|חלקים|סעיפים|הצעות|המלצות|דקות|שעות|ימים|ימי|שבועות|שנים)$/iu
const monthNoun=/^(?:months?|חודשים|חודש)$/iu
// What the check of the table finds: "two issues", "3 טעויות".
const faultNoun=/^(?:issues?|problems?|errors?|mistakes?|discrepanc(?:y|ies)|inconsistenc(?:y|ies)|anomal(?:y|ies)|irregularit(?:y|ies)|mismatch(?:es)?|faults?|בעיות|בעיה|טעויות|טעות|שגיאות|שגיאה|חריגות|ליקויים|אי)$/iu
// "The second largest", "one of the largest", "most of them"
const placed=/(?<![\p{L}\p{N}])(?:(second|2nd)|(third|3rd)|(fourth|4th)|(fifth|5th)|next|another)[ -](?=(?:most|least|largest|biggest|highest|greatest|costliest|smallest|lowest|cheapest|fewest)(?!\p{L}))|(?<!\p{L})ה?(?:(שני|שנייה|שניה)|(שלישי|שלישית)|(רביעי|רביעית)|(חמישי|חמישית)) (?=ה?(?:הכי|גדול|גבוה|יקר|קטן|קטנה|נמוך|נמוכה|זול))/iu
const amongTop=/(?<!\p{L})(?:one of|among|some of|belongs? to|אחד מ\p{L}*|אחת מ\p{L}*|בין|מבין)(?!\p{L})/iu
const monthly=/(?<!\p{L})(?:months?|monthly|quarters?|quarterly|peak(?:s|ed|ing)?|[הב]?חודש(?:ים|י|ית)?|[הב]?רבעון|[הב]?רבעונים)(?!\p{L})/iu
const within=/^(?:within|in|after|for|every|next|last|past|coming|תוך|בתוך|בעוד|אחרי|כל|למשך|ב)$/iu
// "All rows that are not credit notes", "everything except Bezeq": what follows is not what the sentence speaks of.
const leavesOut=/(?<!\p{L})(?:not|non|no|without|except(?: for)?|excluding|besides|apart from|aside from|other than|excl|חוץ|ללא|בלי|למעט|מלבד|פרט|להוציא|ש?אינ[םןוה]|לא)(?:[ .-]+(?:from|for|by|the|any|an?|of|as|be|been|marked|listed|defined|recorded|מ|ה|ל|ב|כ|של|מוגדר\p{L}*|מסומנ\p{L}*|רשומ\p{L}*|\u0001))*[ "'“”״(]*$/iu
const hollow=/(?<!\p{L})(?:empty|blank|unknown|ריק(?:ה|ים|ות)?)(?!\p{L})/iu
const negation=/(?<!\p{L})(?:no|not|none|never|without|neither|nor|n't|אין|לא|ללא|בלי|אף)(?!\p{L})/iu
// Statements that somebody checked the table, or that it is complete and right.
// "Please check" is advice, "no issues were found during the check" is a claim.
const advice=/(?<!\p{L})(?:(?<!(?:the|this|that|an?|my|our|your|quick|careful|full) )(?:check(?! ?(?:ed|s out))|review)|verify|make sure|ensure|should|recommend|consider|if|whether|please|could|might|worth|תבדקו?|בדקו?|לבדוק|כדאי|מומלץ|לוודא|ודאו|אם|האם|אפשר|יש לבדוק)(?!\p{L})/iu
const noFault=/(?<!\p{L})(?:no|not|without|free of|zero|n't|none|never)(?!\p{L})(?:(?! (?:but|however|although) )[^.!?;:—–\n]){0,60}(?:error|mistake|duplicat|issue|problem|inconsisten|discrepan|anomal|irregular|missing|mismatch|wrong|incorrect|inaccura|identical)|(?<!\p{L})(?:no|not|none|never|n't)(?!\p{L})(?:(?! (?:but|however|although|pay|paid|paying) )[^.!?;:—–\n]){0,60} twice(?!\p{L})|(?<!\p{L})(?:אין|לא|אף)(?!\p{L})(?:(?! (?:אבל|אך|לשלם|שילמ\p{L}*) )[^.!?;:—–\n]){0,50} פעמיים(?!\p{L})|(?<!\p{L})(?:אין|לא|ללא|בלי|אף)(?!\p{L})(?:(?! (?:אבל|אך) )[^.!?;:—–\n]){0,50}(?:טעו|שגיא|כפיל|כפול|בעי|חריג|התאמ|חסר|פער|לא נכו|לא מדויק|(?:שורות|רשומות|חשבוניות|ערכים|נתונים|פריטים) זה(?:ות|ים))/iu
const allRight=/(?<!\p{L})(?:has|have|had|is|are|was|were)(?: all)? (?:been )?(?:verified|validated|(?:double|cross)-?checked)(?!\p{L})|(?<!\p{L})(?:everything|all|every|each|the (?:table|data|file|calculations?|sums?|totals?|math|numbers|figures|values|entries|records|invoices|rows))(?!\p{L})(?:(?!n't|(?<!\p{L})(?:not|never|cannot)(?!\p{L}))[^.!?\n]){0,60}(?<!\p{L})(?:(?:correct|accurate|consistent)(?:ly)?|valid|verified|in order|complete|adds? up|match(?:es|ed)?|tall(?:y|ies)|reconciled?|balanced|fine|ok(?:ay)?)(?!\p{L})|(?<!\p{L})[ושה]{0,2}(?:הכו?ל|כל ה\S+|הטבלה|הנתונים|הסכומים|החישובים|החישוב|המספרים|הערכים)(?!\p{L})(?:(?!(?<!\p{L})(?:לא|אין|אינ[םןוה])(?!\p{L}))[^.!?\n]){0,50}(?:תקי[ןנ]|נכו[ןנ]|מדויק|בסדר|מסתדר|תוא[םמ]|עקבי|אומת|נבדק|מאוזנ)/iu
/** "The tax is calculated correctly." Nobody has checked it, unless the text shows the sum itself. "Correct as of today" is a day. */
const oneRight=/(?<!\p{L})(?:tax(?:es)?|vat|gst|(?:sub-?)?totals?|sums?|amounts?|balance|discount|rebate|rate|percentages?|prices?|figures?|results?|calculations?|invoice|offer|quote|bill|receipt)(?!\p{L})(?:(?!n't|(?<!\p{L})(?:not|never|cannot|if|whether)(?!\p{L}))[^.!?\n]){0,40}(?<!\p{L})(?:(?:correct|accurate)(?:ly)?(?!\p{L})(?! as of)|calculated right|(?:is|are|was|were) (?:indeed |also )?right(?= *[.,!;:]| *$))|(?<!\p{L})(?:correct|accurate)(?:ly)? (?:calculated|computed|applied|added)(?!\p{L})|(?<!\p{L})[ושה]{0,2}(?:מע["״']{0,2}מ|סכו(?:ם|מים)|סה["״']{0,2}כ|סך|יתרה|הנחה|אחוז|תוצאה|חישוב|מחיר|חשבונית|הצעה)(?!\p{L})(?:(?!(?<!\p{L})(?:לא|אין|אינ[םןוה]|אם|האם)(?!\p{L}))[^.!?\n]){0,40}(?<!\p{L})(?:ו?נכו(?:ן|נה|נים|נות)(?! ?ל(?:-|–|\d|\p{L}))|מדויק(?:ת|ים|ות)?|תקי(?:ן|נה|נים)|כראוי)(?!\p{L})/iu
const taxName=/(?<!\p{L})ה?(?:tax(?:es)?|vat|gst|mwst|tva|iva|מעמ|מס)(?!\p{L})/iu
/** "Please check whether the amounts are correct" is a request. */
const asksWhether=/(?<!\p{L})(?:if|whether|(?:make|be) sure|ensure|please (?:check|verify|confirm)|let (?:me|us) know|אם|האם|לוודא|ודאו?|וודאו?|לבדוק|בדקו?|אנא|נא)(?!\p{L})/iu
const onlyOnes=/(?:these|those|they|this) (?:are|is) (?:all|the only|every)|(?:אלה|אלו|הן|הם) (?:כל|היחיד)/iu
const again=/(?<!\p{L})(?:duplicat\p{L}*|doubled?|twice|כפול\p{L}*|כפילו\p{L}*|פעמיים)(?!\p{L})/giu
const fault=/(?<!\p{L})(?:errors?|mistakes?|duplicat\p{L}*|doubled?|inconsisten\p{L}*|discrepan\p{L}*|mismatch\p{L}*|incorrect(?:ly)?|wrong(?:ly)?|miscalculat\p{L}*|do(?:es)?(?: not|n't) (?:add|match|tally|fit|correspond|agree)|(?:is|are|was|were)(?: not|n't) (?:correct|right|accurate)|twice|טעות|טעויות|שגיאה|שגיאות|ה?שגוי\p{L}*|כפול\p{L}*|כפילו\p{L}*|פעמיים|(?:לא|אינ[הםןו]) (?:תואמ?ם?|תוא[םמ]|מתאי[םמ]|מסתדר|נכו[ןנ]|מדויק)\p{L}*)(?!\p{L})/iu
/** "It might be a wrong calculation" is a claim too, when it names an amount. */
const perhaps=/(?<!\p{L})(?:could|might|may|possibly|perhaps|likely|ייתכן|יתכן|אולי|כנראה|ככל הנראה)(?!\p{L})/iu,looks=/(?<!\p{L})(?:(?:check|review|verify|make sure|ensure|if|whether|please)|תבדקו?|בדקו?|לבדוק|כדאי|לוודא|ודאו|אם|האם)(?!\p{L})/iu
const ticks=/[✅✔☑✓]\ufe0f?/gu

const cut=(n:number)=>Math.floor(n/100)
const dueDate=(s:Shape)=>s.fields.find(f=>f.kind==='date'&&f.role==='due')
/** A line below the list. word: what a text calls it. below: no sum. last: the sum after "VAT". plain: the sum of the rows, that is known without it. part: a sum before "VAT". */
type End={word:RegExp,values:Exact[],titles:string[],below:boolean,last:boolean,plain:boolean,part:boolean}
/** What a word of a text says about an amount: it is one of these lines, or the sum of the list. whole: only a word like "total". strong: nothing else can be meant. */
type Label={ends:End[],list:boolean,whole:boolean,strong:boolean,
  /** "The total of the items": the last total only when the sentence adds "including VAT". */
  rows?:number,
  /** "It costs": the sum of the list only when the sentence speaks of it, or adds the VAT. */
  cost?:boolean,
  /** The line stands there with its own name. Beside "after the discount" the words mean what they always mean. */
  wide?:Label}
/** What a text says for the lines "Paid" and "Balance due" of an invoice. */
const cameWord=/(?<!\p{L})[והבש]{0,2}(?:paid|prepaid|payments?|received|settled|deposit|advance|מקדמה|שול(?:ם|מו|מה)|שילמת[םן]?|שילמו|תשלום|תשלומים|קיבלנו|התקבלו?)(?!\p{L})/iu
const openWord=/(?<!\p{L})[והבש]{0,2}(?:balance|due|owe[ds]?|owing|outstanding|remaining|remainder|remains|rest(?! of)|left|open|unpaid|pay|receive|transfer|להעביר|העבירו|יתר[הת]?|נותרו?|נשארו?|חוב|לתשלום|לשלם|פתוח)(?!\p{L})/iu
const wholeWord=/(?<!\p{L})[והבשלמ]{0,2}(?:totals?|totall?(?:ed|ing)|sum|altogether|together|סהכ|סך|סכום|סיכום|ביחד|מתוך|(?<=ה)כוללת)(?!\p{L})/iu
/** What is left for certain. "The total due" can also be the total. */
const restWord=/^[והבש]{0,2}(?:balance|remaining|remainder|remains|rest|left|outstanding|יתר[הת]?|נותר[הו]?|נשאר[הו]?)$/iu
/** Other words for the same line. */
const likeWords=[/^(?:vat|tax|gst|מעמ|מס)$/iu,/^(?:discounts?|rebate|reduction|הנחה)$/iu,/^(?:budget|allocated|allocation|allowance|תקציב)$/iu]
/** "Including VAT", "before the discount": the line behind it is not what the amount is. */
const besideWord=/^(?:including|incl|inclusive|with|without|before|after|excluding|excl|exclusive|plus|minus|less|ה?כולל|לפני|ללא|בלי|עם|אחרי|לאחר|פחות|בתוספת|בניכוי)$/iu,addedWord=/^(?:including|incl|inclusive|with|after|plus|ה?כולל|עם|אחרי|לאחר|בתוספת)$/iu,lessWord=/^(?:minus|less|פחות|בניכוי)$/iu
/** Words between "after" and the line: "after deducting your deposit". */
const besideFill=/^(?:the|an?|any|and|or|rate|this|that|your|our|deducting|subtracting|applying|adding|removing|paying|[,&().]|ו|או|ניכוי|הפחתת|הורדת|קיזוז|הוספת)$/iu
const verbWord=/^(?:is|was|are|were|be|now|comes?|came|amounts?|to|[=:]|הוא|היא|יהיה|תהיה|עומד\p{L}*|על)$/iu
const halfWord=/^ה?(?:sub(?:-?(?:total|sum)s?)?|net|before|excl.*|without|לפני|ללא|בלי|ביניים|נטו)$/iu
/** Here another part of a sentence begins. */
const nextPart=/^(?:[,;–—-]|from|and|so|but|while|whereas|with|leaving|plus|after|minus|less|since|because|as|then|which|where|ו|אבל|אך|כך|לכן|ואילו|עם|ועוד|בתוספת|אחרי|לאחר|כאשר|כש)$/iu
const differs=/(?<!\p{L})(?:difference|gap|[הבו]{0,2}הפרש)(?!\p{L})/iu
/** "Your payment of 400.00" came, "please make the payment of 712.15" asks for it. */
const paymentWord=/^[והבש]{0,2}(?:payments?|תשלום|תשלומים)$/iu,asking=/(?<!\p{L})(?:please|kindly|make|send|arrange|settle|process|submit|complete|due|outstanding|remaining|pending|expect\p{L}*|await\p{L}*|left|[ושה]{0,2}(?:נותר|נשאר)\p{L}?|יתר[הת]|נא|אנא|בבקשה|לבצע|להסדיר|להשלים|להעביר)(?!\p{L})/iu
const costWord=/^[וש]{0,2}(?:costs?|expenses?|spen[dt]|spending|came|comes?|עלה|עלתה|עלו|ה?עלות|ה?הוצא(?:ה|ות))$/iu
/** Several of them: "the cost of all services", "each row". "A moving service" is only one. */
const listWords=/(?<!\p{L})(?:items|rows|lines|entries|products|services|goods|positions|articles|list|(?:each|every|all|per) (?:\p{L}+ )?(?:item|row|line|entry|product|service|position|article)|[הבוכל]{0,2}(?:פריטים|פריטי|שורות|מוצרים|שירותים|פעולות|רשימה)|כל (?:ה?פריט|ה?שורה|ה?מוצר|ה?שירות|ה?פעולה))(?!\p{L})/iu
const listWord=/(?<!\p{L})(?:items?|rows?|lines?|entries|products?|services?|goods|positions?|articles?|list|[הבוכל]{0,2}(?:פריט|שור(?:ה|ות)|מוצר|שירות|פעול|רשימה|עמוד(?:ה|ת)?|טור)\p{L}*)(?!\p{L})/iu
/** What the program calculates for these rows. Every column that cannot be added up for certain stays out. */
class Reckoner{
  private known=new Map<string,Figures>()
  shape:Shape;paid?:Field;day?:Field
  due?:Field;today:number
  constructor(public table:Table,now:Date){this.shape=shapeOf(table);this.paid=payment(this.shape);this.day=mainDate(this.shape);this.due=dueDate(this.shape);this.today=now.getFullYear()*10000+now.getMonth()*100+100+now.getDate()}
  /** Is "VAT 18%" below the list 18 % of what stands above it? Nothing when no line says its rate. */
  taxFits():boolean|undefined{
    const main=mainAmount(this.shape),list=main&&this.of(nothing).sums.find(s=>s.field.index===main.index)?.sum,above=list?[list]:[];let fits:boolean|undefined,run=list
    for(const x of main?footLines(this.table):[]){
      const title=titleOf(x),n=x.cells[main!.index].number,[,a,b='']=/(\d+)(?:[.,](\d+))? ?%/u.exec(title)??[];if(!n)continue
      if(a&&taxName.test(tidy(title)))fits=(fits??true)&&above.some(y=>compare(size(minus(times(y,{units:BigInt(a+b),scale:b.length+2}),n)),exact(1,2))<=0)
      // The list with "Delivery" or without "Rebate" is a sum too, also when no line says it.
      if(run&&!this.table.sums.includes(x)){run=add(run,lessWord.test(title)?times(size(n),exact(-1)):n);above.push(run)}
      above.push(n)
    }
    return fits
  }
  private lines?:End[]
  /** The sums of the table, "VAT" between them and the lines below the last one, each with the words that a text has for it. */
  get ends():End[]{
    if(this.lines)return this.lines
    const t=this.table,feet=footLines(t),found=new Map<string,End>(),wrong=new Set(t.sums.length>50?[]:written(t).map(w=>w.row)),main=mainAmount(this.shape)
    let end:ReturnType<typeof footTotal>
    try{end=main&&feet.length?footTotal(t,main):undefined}catch(e){if(!(e instanceof Trouble))throw e}
    if(end?.row&&!end.fits)wrong.add(end.row)
    // "Total" after "Subtotal" and "VAT", when the table does not have it.
    if(end&&!end.row)found.set('',{word:wholeWord,values:[end.value],titles:[],below:false,last:true,plain:false,part:false})
    for(const x of feet.length?feet:t.sums.length>50?[]:t.sums){
      const full=x.cells.filter(c=>c.text),value=full.find(c=>c.number)?.number,title=titleOf(x),below=!!t.below?.includes(x),last=end?.row===x
      if(wrong.has(x)||full.length!==2||!value||!title)continue
      const all=words(title).filter(w=>/^\p{L}+$/u.test(w)),sum=all.find(w=>wholeWord.test(w))
      // "Total excl. VAT" above "Total incl. VAT" is called "before VAT" or "excl.", and never the total.
      const part=below||last?undefined:all.find(w=>/^(?:sub(?:-?(?:total|sum)s?)?|net|before|excl.*|without|לפני|ללא|בלי|ביניים|נטו)$/iu.test(w)),own=part??(below?undefined:sum)??all.find(footTitle)??sum??all[0]
      if(!own)continue
      const same=likeWords.find(p=>p.test(own))?.source.slice(1,-1)??own
      const mine=openWord.test(title)?openWord:cameWord.test(title)?cameWord:new RegExp('(?<!\\p{L})[והבש]{0,2}'+same+'(?!\\p{L})','iu'),word=last?new RegExp(mine.source+'|'+wholeWord.source,'iu'):mine,e=found.get(word.source)
      if(e){e.values.push(value);e.titles.push(title);e.below&&=below;e.last||=last;e.plain&&=!last;e.part&&=!!part}else found.set(word.source,{word,values:[value],titles:[title],below,last,plain:!below&&!last&&!part&&/^(?:totals?|sums?|סהכ|סך|סיכום)$/iu.test(own),part:!!part})
    }
    // "Sum" above "VAT" and "Altogether" is one of a part, like "Subtotal".
    if([...found.values()].some(e=>e.last))for(const e of found.values())if(e.plain)Object.assign(e,{plain:false,part:true})
    this.closing=feet.length>0
    return this.lines=[...found.values()].filter(e=>e.below||e.last||feet.length||e.values.length===1)
  }
  /** Do the lines stand below one list, as in an invoice? Known after `ends`. */
  closing=false
  of(scope:Scope):Figures{
    const key=JSON.stringify([[...scope.names].map(([i,n])=>[i,n.values]),scope.paid,scope.time,scope.rows,scope.among?.key,scope.side]),before=this.known.get(key)
    if(before)return before
    const t=this.table,dated=scope.time?.due?this.due:this.day,where:Condition[]=[...scope.names.values()].map(n=>({kind:'is',field:n.field,values:n.values}))
    if(scope.paid!==undefined&&this.paid)where.push({kind:'flag',field:this.paid,yes:scope.paid})
    if(scope.time&&dated)where.push({kind:'days',field:dated,spans:scope.time.parts??[scope.time]})
    let rows:Row[]=[]
    try{rows=t.gap||scope.paid!==undefined&&!this.paid||scope.time&&!dated?[]:choose(t,where).rows}catch(e){if(!(e instanceof Trouble))throw e}
    if(scope.rows)rows=rows.filter(x=>scope.rows!.includes(x.id))
    if(scope.among)rows=rows.filter(x=>scope.among!.ids.has(x.id))
    const main=mainAmount(this.shape),out=scope.side==='out'
    if(scope.side)rows=rows.filter(x=>{const n=main&&x.cells[main.index].number;return !!n&&(out?n.units<0n:n.units>0n)})
    const sums=!rows.length?[]:amounts(this.shape).flatMap(field=>{
      try{
        // The largest expense is the one furthest below zero.
        const x=average(t,rows,field),max=edge(t,rows,field,out&&field.index===main?.index).value,min=edge(t,rows,field,!(out&&field.index===main?.index)).value
        // The balance of these rows is the last one, and never their sum.
        const last=lastBalance(t,field,rows)
        return !last&&rows.length>1&&moves(t,field)?[]:[{field,sum:last?.cells[field.index].number??x.sum,average:x.value,digits:x.digits,max,min}]
      }catch(e){if(!(e instanceof Trouble))throw e;return []}
    })
    const day=this.day,months=day?new Set(rows.flatMap(r=>{const d=r.cells[day.index].days;return d?[cut(d.from)]:[]})).size:0
    const figures={rows,sums,months,cells:rows.length>200?[]:rows.flatMap(r=>r.cells.flatMap(c=>c.number?[c.number]:[])),
      distinct:new Map(this.shape.fields.filter(f=>f.kind==='text'&&!f.flag).map(f=>[f.index,new Set(rows.map(r=>sameName(cellText(r,f.index))).filter(s=>s)).size]))}
    this.known.set(key,figures)
    return figures
  }
  /** Has one of these documents this day? surely: a document without any day has not. */
  dated(id:Field,values:string[],day:Span,surely=false):boolean{
    const rows=this.of({names:new Map([[id.index,{field:id,values}]])}).rows,days=rows.flatMap(x=>x.cells.flatMap(c=>c.days?[c.days]:[]))
    return !surely&&!days.length||days.some(d=>d.from===day.from&&d.to===day.to)
  }
  /** The places of a name among all others, by its sum, its largest row (single) or its number of rows (counted): 1 is the top. Nothing means that it cannot be told. */
  places(field:Field,who:string[],low:boolean,scope:Scope,counted:boolean,single:boolean):number[]|undefined{
    return this.ranked(()=>groups(this.table,this.of({...scope,names:new Map([...scope.names].filter(([i])=>i!==field.index))}).rows,field).filter(g=>g.name),g=>who.some(w=>sameName(w)===sameName(g.name)),low!==(scope.side==='out'&&!counted),counted,single)
  }
  /** The same for a month, a quarter or a year among the others. */
  season(span:Span,low:boolean,scope:Scope,counted:boolean):number[]|undefined{
    const from=span.from??0,to=span.to??0,months=cut(to)-cut(from),day=this.day,first=from%100===1,at=Math.floor(from/100)%100
    const every=!first||to%100<28?undefined:months===0?'month':months===2&&at%3===1?'quarter':months===11&&at===1?'year':undefined
    if(!day||!every)return
    return this.ranked(()=>groups(this.table,this.of({...scope,time:undefined}).rows,day,every),g=>g.rows.some(r=>{const d=r.cells[day.index].days;return !!d&&d.from>=from&&d.to<=to}),low!==(scope.side==='out'&&!counted),counted,false)
  }
  private ranked(list:()=>{name:string,rows:Row[]}[],mine:(g:{name:string,rows:Row[]})=>boolean,low:boolean,counted:boolean,single:boolean):number[]|undefined{
    const main=mainAmount(this.shape)
    try{
      const found=list(),at=(value:(rows:Row[])=>Exact|undefined)=>{
        const all=found.flatMap(g=>{const n=value(g.rows);return n?[{mine:mine(g),n}]:[]}),own=all.find(x=>x.mine)
        return !own?[]:all.filter(x=>compare(x.n,own.n)===0).map((_,i)=>all.filter(x=>compare(x.n,own.n)*(low?-1:1)>0).length+1+i)
      }
      if(!found.length)return
      return counted||!main?at(rows=>exact(rows.length)):[...at(rows=>total(this.table,rows,main).sum),...(single?at(rows=>edge(this.table,rows,main,low).value):[])]
    }catch(e){if(!(e instanceof Trouble))throw e;return}
  }
  private counts?:Set<number>
  /** How many faults the program finds: all of them, those of one kind, and the kinds. */
  faults():Set<number>{
    if(this.counts)return this.counts
    const t=this.table,all=t.gap?0:checkLines(t,en=>en).length,doubled=t.gap?0:twice(t).length+equals(t).length,wrong=t.gap?0:rules(t).reduce((n,x)=>n+x.wrong.length,0)
    return this.counts=new Set([all,doubled,wrong,doubled+wrong,Number(doubled>0)+Number(wrong>0)].filter(n=>n))
  }
}
/** Is the number of the text this figure? Whole amounts stand for amounts with cents, and "about 36,500" for 36,554. */
function near(n:Exact,x:Exact|undefined,rough:boolean):boolean{
  if(!x)return false
  const a=size(n),b=size(x)
  if(compare(a,b)===0||a.scale<b.scale&&b.units>=10n**BigInt(b.scale+2)&&compare(round(b,a.scale),a)===0)return true
  if(!rough||!isInteger(a))return false
  let whole=a.units/10n**BigInt(a.scale),step=0
  while(whole>=100n&&whole%10n===0n&&step<9){whole/=10n;step++}
  const unit=10n**BigInt(step),down=round(b,0).units/unit*unit,up=(round(b,0).units+unit/2n)/unit*unit,value=a.units/10n**BigInt(a.scale)
  return value===down||value===up
}
/** "1.567" and "1,567" can also be meant the other way round. */
const readings=(t:Token&{kind:'number'}):Exact[]=>{const [,whole,part]=/^[^\d]*(\d{1,3})[.,](\d{3})[^\d]*$/u.exec(t.text)??[];return whole?[t.value,exact(BigInt(whole+part),0),exact(BigInt(whole+part),3)]:[t.value]}

/** cell: only one cell of a table, without the words of its row. */
type Unit={text:string,tokens:Token[],cell?:boolean}
type Read={ok:boolean,scope:Scope,why?:string,
  /** The sentence names somebody, and not only what somebody of the request bought. Or it says what is paid. */
  named?:boolean,flagged?:boolean,
  /** The sentence sets somebody or a month against all the others, or names a fault. What comes next can be about all rows again. */
  compares?:boolean}
/** Numbers of documents without letters: "orders 1007, 1019 and 1052", "1007: 6,299.30". Alone they are only a number. */
function numbered(list:Token[],shape:Shape):Token[]{
  const id=rowName(shape),known=new Set(id?.values),plain=(t:Token|undefined)=>!!t&&(t.kind==='number'&&!t.money||t.kind==='time'&&!shape.years.includes(Number(t.text)))&&/^\d{3,}$/u.test(t.text)&&known.has(t.text)
  if(!id||!list.some(plain))return list
  const out=[...list],word=(i:number)=>out[i]?.kind==='word'?out[i].text:'',mine=(t:Token|undefined)=>t?.kind==='name'&&t.field.index===id.index
  out.forEach((t,i)=>{
    if(!plain(t))return
    let k=i-1
    while(/^(?:[,&#]|and|or|ו|או)$/iu.test(word(k)))k--
    if(!mine(out[k]))while(/^(?:[,&#:.(–—-]|and|or|no|nr|nos|numbers?|is|are|was|were|namely|ו|או|מספר|מספרים|מס|הן|הם|היא|הוא|היו|היתה|הייתה)$/iu.test(word(k)))k--
    if(/^(?:היא|הוא|הייתה|היתה|היה|:)$/u.test(word(i-1)))while(/^(?:ביותר|הכי|ה?(?:גדול|גבוה|יקר|קטנ|קטן|נמוכ|נמוך|שני|שנייה|שלישי)\p{L}{0,2})$/u.test(word(k)))k--
    const noun=out[k],counts=!(noun?.kind==='rows'&&!noun.many)&&/(?:number|count|total|sum|many|מספר|כמות|סך)$/iu.test(out.slice(Math.max(0,k-3),k).filter(x=>x.kind==='word'&&!/^(?:of|the|our|all|של|ה|כל)$/iu.test(x.text)).map(x=>x.text).join(' '))
    const first=k<0&&/^[:,(|–—-]$/u.test(word(i+1))&&out.slice(i+1).some(x=>x.kind==='number'||x.kind==='time'||x.kind==='name')
    if(first||mine(noun)||!counts&&(noun?.kind==='rows'||noun?.kind==='column'&&noun.field.index===id.index))out[i]={kind:'name',field:id,values:[t.text],text:t.text}
  })
  return out
}
const merged=(list:(Token&{kind:'name'})[])=>({field:list[0].field,values:[...new Set(list.flatMap(n=>n.values))]})
/** What a sentence says about paid and open: yes or no, or a status of its own like "overdue". */
type Mark={at:number,yes?:boolean,values?:string[]}
/** "Open" means everything that is not paid. Beside "Overdue" it is also one value of this column. */
function narrowed(list:Token[],paid:Field|undefined):Token[]|undefined{
  const flag=paid?.flag,all=!flag||!states(paid!).length?[]:[flag.yes,flag.no].flatMap(l=>l.length>1?l:[]),stem=(s:string)=>tidy(s).replace(/(?<=[א-ת]{3})(?:ה|ת|ות|ים)$/u,'')
  let found=false
  const out=list.map((t):Token=>{
    const value=t.kind==='word'?all.find(v=>stem(v)===stem(t.text)):undefined
    if(!value)return t
    found=true;return {kind:'name',field:paid!,values:[value],text:t.text}
  })
  return found?out:undefined
}
/** One sentence, list item or table cell against one table. context: the rows of the heading or of the sentence before.
 * base: those of the request. listed: a line of a list stands right above, so that its words hold here too. */
function readUnit(r:Reckoner,unit:Unit,context:Scope,given:Exact[],letter:boolean,base=nothing,listed=false):Read{
  const read=readTokens(r,unit,context,given,letter,base,listed),other=read.ok?undefined:narrowed(unit.tokens,r.paid),again=other&&readTokens(r,{...unit,tokens:other},context,given,letter,base,listed)
  return again?.ok?again:read
}
function readTokens(r:Reckoner,unit:Unit,context:Scope,given:Exact[],letter:boolean,base:Scope,listed:boolean):Read{
  const list=unit.tokens.filter(t=>t.kind!=='word'||!/^["'“”„״׳*_`]$/u.test(t.text)),plain=unit.text,flags:Mark[]=[]
  let rest=' '+tidy(plain)+' '
  const joined=list.map(t=>t.kind==='word'?tidy(t.text):t.kind==='column'&&t.field.index===r.paid?.index?'\u0003':'\u0001').join(' '),spots:number[]=[];let spot=0
  for(const t of list){spots.push(spot);spot+=(t.kind==='word'?tidy(t.text).length:1)+1}
  /** Where a word of the text stands among the tokens. */
  const spotOf=(m:RegExpMatchArray)=>spots.filter(s=>s<=m.index!+(m[0].length-m[0].trimStart().length)).length-1
  if(r.paid){
    const field=r.paid
    rest=joined
    const find=(p:RegExp,yes:boolean)=>{for(const m of rest.matchAll(p)){const i=spotOf(m);if(i>=0)flags.push({at:i,yes})}rest=rest.replace(p,x=>'\u0002'.repeat(x.length))}
    // The words of the table itself: paid is "no".
    const plainly=(all:string[])=>[...new Set(all.map(v=>words(v).join(' ')).filter(v=>v))].sort((a,b)=>b.length-a.length).join('|')
    const said=(not:string,values:string[])=>new RegExp(`(?<!\\p{L})(?:\\u0003|${plainly([field.name])})(?: (?:is|are|was|were|as|to|column|field|value|status|marked|listed|set|equals?|shows?|says?|still|all|[=:]|הוא|היא|הם|הן|ערך|מסומ[ןנ]\\p{L}*|רשום|כ))+${not} (?:${plainly(values)})(?!\\p{L})`,'giu')
    const {yes,no}=field.flag!
    find(said(' (?:not|אינו|אינה)',['yes','true','כן',...yes]),false);find(said('',['no','false','לא',...no]),false);find(said('',['yes','true','כן',...yes]),true)
    // The VAT that somebody has to pay to the state is that of all invoices.
    if(list.some(t=>t.kind==='column'&&t.field.role==='vat'))rest=rest.replace(re(toPay,toPayHe),x=>'\u0002'.repeat(x.length))
    find(unpaidWord,false);find(paidWord,true)
    flags.sort((a,b)=>a.at-b.at);rest=' '+rest+' '
  }
  // "17 payments came in, 29 went out"
  const sided:{at:number,side:'out'|'in'}[]=[]
  if(r.shape.mixed===true&&!r.shape.sides){
    // "Expenses" is also a word for the rows.
    const said=list.map(t=>t.kind==='word'||t.kind==='rows'?tidy(t.text):'\u0001'),begins=said.map((_,i)=>said.slice(0,i).reduce((n,x)=>n+x.length+1,0));let left=said.join(' ')
    for(const [p,side] of [[inWord,'in'],[outWord,'out']] as const){
      // "Three invoices are paid" is about the column "Paid", also when some rows are credit notes.
      for(const m of left.matchAll(p)){const at=begins.filter(b=>b<=m.index!+(m[0].length-m[0].trimStart().length)).length-1;if(rest[spots[at]+1]!=='\u0002')sided.push({at,side})}
      left=left.replace(p,x=>'\u0002'.repeat(x.length))
    }
    sided.sort((a,b)=>a.at-b.at)
  }
  // "Order no. 1040" is one, "no orders from Bezeq" is none.
  const ahead=(at:number,own:boolean)=>{const s=(r.paid?rest.slice(1):joined).slice(0,spots[at]);return own?s.replace(/(?<!\p{L})no ?\.? *$/iu,''):s}
  // "Paid" and "Balance due" below the sum are no names of rows: "You have paid 200.00, the balance due is 180.00."
  const closed=(t:Token)=>t.kind==='name'&&r.ends.some(e=>t.values.every(v=>e.titles.includes(v)))
  const allNames=list.flatMap((t,at)=>t.kind==='name'&&!closed(t)&&!leavesOut.test(ahead(at,t.field.own))?[{...t,at}]:[]),nameTokens=allNames.filter(n=>n.field.index!==r.paid?.index)
  const fields=[...new Set([...nameTokens.map(n=>n.field.index)])],documents=nameTokens.filter(n=>n.field.own)
  // "Due 20/05/2026" speaks of the due dates.
  const dueAt=(at:number)=>{let k=at-1;while(list[k]?.kind==='time'||list[k]?.kind==='word'&&dueLink.test(list[k].text))k--;const t=list[k];return r.due&&(t?.kind==='column'?t.field.index===r.due.index:t?.kind==='word'&&dueWord.test(t.text))?k:-1}
  // "A-301 is overdue since 3 February": a day of this row in another column is no condition.
  const timeTokens=list.flatMap((t,at)=>t.kind==='time'&&t.span&&!(dueAt(at)<0&&t.span.from!==undefined&&t.span.from===t.span.to&&documents.some(d=>r.dated(d.field,d.values,t.span!,true)))?[{span:t.span as Time,at}]:[])
  // "Invoice A-301, due 5 February" and "the invoices due in May" can be paid.
  const tied=timeTokens.map(t=>dueAt(t.at)).filter(k=>k>=0&&!/^overdue$/iu.test(list[k].text))
  if(documents.length)flags.splice(0,flags.length,...flags.filter(f=>!tied.includes(f.at)))
  // "Open and overdue" are both. In "overdue and not paid yet" the second word says nothing new.
  const stated:Mark[]=[],listOf=(m:Mark)=>m.values??(m.yes?r.paid!.flag!.yes:r.paid!.flag!.no)
  for(const m of [...flags,...allNames.filter(n=>n.field.index===r.paid?.index).map((n):Mark=>({at:n.at,values:n.values}))].sort((a,b)=>a.at-b.at)){
    const last=stated.at(-1),between=last?list.slice(last.at+1,m.at):[]
    if(!last||!last.values&&!m.values||between.some(t=>t.kind!=='rows'&&(t.kind!=='word'||!/^(?:and|or|[,&/]|still|yet|currently|also|the|ו|או|ה|עדיין|עוד|גם)$/iu.test(t.text)))){stated.push(m);continue}
    const plainly=[last,m].find(x=>!x.values),status=[last,m].find(x=>x.values)!,said=plainly&&list[plainly.at],value=said?.kind==='word'&&listOf(plainly!).some(v=>tidy(v)===tidy(said.text))
    const both=[...new Set([...listOf(last),...listOf(m)])],no=r.paid!.flag!.no
    stated[stated.length-1]=plainly&&!value&&!between.some(t=>/^(?:or|או)$/iu.test(t.text))&&status.values!.every(v=>listOf(plainly).includes(v))?{at:m.at,values:status.values}:both.length===no.length&&both.every(v=>no.includes(v))?{at:m.at,yes:false}:{at:m.at,values:both}
  }
  /** Without the status of the text before it, when the sentence has its own. */
  const kept=(names:Map<number,{field:Field,values:string[]}>)=>stated.length?new Map([...names].filter(([i])=>i!==r.paid?.index)):names
  const status=(m:Mark|undefined):[number,{field:Field,values:string[]}][]=>m?.values?[[r.paid!.index,{field:r.paid!,values:m.values}]]:[]
  // "Row 19", "rows 32 and 74": lines of the file.
  const lineAt=new Set<number>(),lines:number[]=[]
  list.forEach((t,i)=>{
    // "השורה 5 והשורה 8", but not "5 rows"
    const another=(x:Token|undefined)=>!!x&&/^ו?ב|^וה/u.test(x.text)
    if(!/(?<!\p{L})(?:rows?|lines?)$|שור(?:ה|ות|ת)$/iu.test(t.text)||list[i-1]?.kind==='number'&&!another(t))return
    let at=i+1
    while(list[at]?.kind==='word'&&/^(?:no|nr|numbers?|#|\.|מספר|מס)$/iu.test(list[at].text))at++
    for(;;){
      const n=list[at],line=n?.kind==='number'&&!n.money?integer(n.value):undefined
      const then=list[at+1]
      if(line===undefined||then?.kind==='rows'&&!another(then))return
      lineAt.add(at);lines.push(line)
      let next=at+1
      while(list[next]?.kind==='word'&&/^(?:[,&–-]|and|or|to|ו|עד)$/iu.test(list[next].text))next++
      if(next===at+1)return
      at=next
    }
  })
  // "In March and May we had 12 orders with 85,005.05", but "from 1 January to 27 December" is everything between them.
  const linked=(p:RegExp)=>timeTokens.length>1&&timeTokens.every((t,i)=>!i||list.slice(timeTokens[i-1].at+1,t.at).every(x=>x.kind==='word'&&p.test(x.text)))
  const ranged=timeTokens.length===2&&(linked(/^(?:[,–—-]|to|until|till|through|up|the|months?|of|עד|ועד|ל|חודש)$/iu)&&timeTokens[1].at-timeTokens[0].at>1||linked(/^(?:and|the|months?|of|ו|ל|חודש)$/iu)&&/^(?:between|בין)$/iu.test(list[timeTokens[0].at-1]?.text??''))
  const enumerated=!ranged&&linked(/^(?:[,&]|and|or|in|of|the|months?|ו|או|ב|חודש|חודשים)$/iu)
  for(const t of [...timeTokens]){
    const due=dueAt(t.at)>=0,end=!ranged&&(upTo.test(joined.slice(0,spots[t.at]))||/^ל\p{L}/u.test(list[t.at].text)&&/(?<!\p{L})נכון $/u.test(joined.slice(0,spots[t.at])))
    // A table without days says nothing about a day to come.
    if(!due&&end&&!r.day&&t.span.to!>=r.today){timeTokens.splice(timeTokens.indexOf(t),1);continue}
    if(due||end)t.span={...(end?{}:{from:t.span.from}),to:t.span.to,...(due?{due}:{})}
  }
  const issued=timeTokens.filter(t=>!t.span.due),days=issued.length?issued:timeTokens
  // What holds for the next sentence too. Paid and open in one sentence say nothing about it.
  const first=stated.find(m=>!m.values),whole:Mark|undefined=!stated.length?undefined:!first?{at:0,values:[...new Set(stated.flatMap(listOf))]}:stated.every(m=>m.values?m.values.every(v=>listOf(first).includes(v)):m.yes===first.yes)?first:undefined
  const scope:Scope={among:context.among,side:sided.length?sided.every(x=>x.side===sided[0].side)?sided[0].side:undefined:context.side,rows:lines.length&&!documents.length?lines:fields.length||stated.length||timeTokens.length||sided.length?undefined:context.rows,names:new Map([...kept(context.names),...status(whole)]),paid:stated.length?whole?.yes:context.paid,
    time:days.length?days.length===1?days[0].span:{from:Math.min(...days.map(t=>t.span.from??0)),to:Math.max(...days.map(t=>t.span.to??99999999)),...(enumerated?{parts:days.map(t=>t.span)}:{}),...(issued.length?{}:{due:true})}:context.time}
  for(const i of fields)scope.names.set(i,merged(nameTokens.filter(n=>n.field.index===i)))
  const party=(f:Field)=>parties.includes(f.role!),whose=[...base.names.values()].some(n=>party(n.field))
  const named=nameTokens.some(n=>!n.field.own&&(!base.names.size||base.names.has(n.field.index)||!whose&&party(n.field))),flagged=stated.length>0,bad=(why:string):Read=>({ok:false,scope,why,named,flagged})

  // Claims that nobody checked.
  if(!advice.test(plain)||perhaps.test(plain)&&!looks.test(plain)&&fault.test(plain)&&list.some(t=>t.kind==='number'&&(t.money||t.value.scale>0))){
    const clean=r.table.gap?undefined:{doubled:twice(r.table).length+equals(r.table).length>0,wrong:rules(r.table).some(x=>x.wrong.length)}
    const taxed=taxName.test(tidy(plain))&&!/(?<!\p{L})(?:totals?|sums?|all|every\p{L}*|amounts|סכומים|הכל|כל)(?!\p{L})/iu.test(plain)?r.taxFits():undefined,taxWrong=/(?<!\p{L})(?:not|n't|never|incorrectly|wrongly)(?!\p{L})[^.!?]{0,30}(?:correct|right|accurate|calculated|computed)|(?<!\p{L})(?:לא|אינו|אינה)(?!\p{L})[^.!?]{0,20}(?:נכון|כראוי|מדויק)/iu
    if(taxed&&taxWrong.test(plain)&&!asksWhether.test(plain))return bad('claim')
    if((allRight.test(plain)||oneRight.test(plain)&&!taxed)&&!asksWhether.test(plain)&&!(fault.test(plain)&&/(?<!\p{L})(?:though|although|but|except|however|apart from|אבל|אך|חוץ|מלבד|למעט)(?!\p{L})/iu.test(plain))||onlyOnes.test(plain))return bad('claim')
    if(noFault.test(plain)&&!(clean&&/duplicat|twice|identical|כפיל|כפול|פעמיים| זה(?:ות|ים)/iu.test(plain)&&!/error|mistake|issue|problem|inconsist|discrep|wrong|incorrect|inaccura|טעו|שגיא|בעי|לא מדויק/iu.test(plain)&&!clean.doubled))return bad('claim')
    if(fault.test(plain)&&!noFault.test(plain)&&taxed!==false){
      const id=rowName(r.shape)??r.shape.fields.find(f=>f.role==='document'),said=nameTokens.filter(n=>n.field.index===id?.index).flatMap(n=>n.values)
      // "INV-1017 is there twice" is not true because its amounts do not add up.
      const at=!clean?[]:[...plain.search(again)<0?[]:[...twice(r.table).flatMap(d=>d.rows),...equals(r.table).flatMap(x=>[x.before,x.row])],...fault.test(plain.replace(again,' '))?rules(r.table).flatMap(x=>x.wrong.map(w=>w.row)):[]],found=at.map(x=>id?cellText(x,id.index):String(x.id))
      if(!found.length||said.some(s=>!found.includes(s))||lines.some(n=>!at.some(x=>x.id===n)))return bad('claim')
    }
  }
  // "The total per supplier is 36,554.24": that is all of them together.
  if(!nameTokens.length&&!r.table.gap)for(const [i,t] of list.entries()){
    if(t.kind!=='number')continue
    const word=(k:number)=>list[k]?.kind==='word'?tidy(list[k].text):'',is=/^(?:is|was|:|=|הוא|היה|היא)$/iu.test(word(i-1))?i-2:-1,what=list[is],month=/^(?:month|חודש)$/iu.test(word(is))
    const by=month?r.day:what?.kind==='column'&&what.field.kind==='text'?what.field:undefined,front=is-(word(is-1)==='the'?2:1)
    // "לכל הספקים" are all suppliers, "לכל ספק" is each of them.
    if(!by||!/^(?:per|by|each|every|לפי|לכל|כל)$/iu.test(word(front))||/כל$/u.test(word(front))&&/^ה\p{L}+(?:ים|ות)$/u.test(what.text))continue
    const f=r.of(scope),same=f.sums.filter(x=>compare(x.sum,t.value)===0),parts=same.length?groups(r.table,f.rows,by,month?'month':undefined):[]
    if(parts.length>1&&!parts.some(g=>same.some(x=>compare(g.rows.reduce((s,y)=>add(s,y.cells[x.field.index].number??exact(0)),exact(0)),t.value)===0)))return bad('claim')
  }
  // "Row 5 shows that 200.00 was paid": a line below the list, or a sum.
  const feet=[...r.table.sums,...r.table.below??[]].filter(x=>lines.includes(x.id)),footed=feet.length>0&&lines.every(n=>feet.some(x=>x.id===n))
  if(lines.length&&!r.table.gap&&!footed){
    const known=documents.length?r.of({names:new Map([[documents[0].field.index,merged(documents.filter(n=>n.field===documents[0].field))]])}).rows:r.table.rows
    if(lines.some(n=>!known.some(x=>x.id===n)))return bad('row')
    // "Row 19" in a letter to Dana is a row of Dana, and one below "not paid yet" is not paid.
    const mine=r.of({names:new Map([...kept(base.names),...listed?[...kept(context.names)].filter(([i])=>i===r.paid?.index):[]].filter(([i])=>!fields.includes(i))),paid:!stated.length&&listed?context.paid:undefined}).rows
    if(lines.some(n=>!mine.some(x=>x.id===n)))return bad('row')
  }
  // A number of a document that the table does not have, and a document with somebody else's name.
  const id=rowName(r.shape)
  if(id&&!r.table.gap){
    const like=id.values.map(v=>/^(\p{L}{1,6}[-/ ]?)\d+$/u.exec(v)?.[1]).find(x=>x)
    if(like)for(const m of plain.matchAll(new RegExp('(?<![\\p{L}\\p{N}])'+like.replace(/[-/ ]$/u,'[-/ ]?')+'\\d+(?![\\p{N}])','giu')))if(!nameTokens.some(n=>n.field.index===id.index&&n.values.some(v=>words(v).join('')===words(m[0]).join(''))))return bad('document')
    const said=nameTokens.filter(n=>n.field.index===id.index),each=new Set(said.flatMap(n=>n.values))
    if(said.length&&!negation.test(rest)&&!(said.length>1&&stated.length>1)){
      // An invoice in a letter to Bezeq is one from Bezeq, and one in a list of open invoices is open.
      const names=[...[...kept(base.names),...listed?kept(context.names):[]].filter(([i])=>!fields.includes(i)),...[...scope.names].filter(([i])=>fields.includes(i)||stated.length&&i===r.paid?.index)].filter(([i])=>i!==id.index)
      const paid=stated.length?scope.paid:listed?context.paid:undefined
      if([...each].some(v=>!r.of({names:new Map([...names,[id.index,{field:id,values:[v]}]]),paid}).rows.length))return bad('row')
    }
    if(said.length&&timeTokens.some(t=>t.span.due&&!r.of({names:new Map([[id.index,merged(said)]]),time:t.span}).rows.length))return bad('day')
    // "INV-1000 (2026-01-01)": the day of this row.
    for(const n of said){
      let at=n.at+1
      while(list[at]?.kind==='word'&&/^(?:[(,:–-]|dated?|from|of|on|מתאריך|תאריך|מיום|מ)$/iu.test(list[at].text)&&at<n.at+5)at++
      const day=at>n.at+1?list[at]:undefined
      if(day?.kind==='time'&&day.span?.from&&day.span.from===day.span.to&&!r.dated(id,n.values,day.span))return bad('day')
    }
  }
  const has=(p:RegExp)=>plain.search(p)>=0,tidied=' '+tidy(plain)+' ',word=(p:RegExp)=>tidied.search(p)>=0
  const averages=word(averageWord),top=word(topWord),low=word(lowWord),sums=word(sumWord)||word(oweWord)&&!list.some(t=>t.kind==='rows'),percent=/%|percent|אחוז/iu
  // "Bezeq is the most expensive supplier", "the second largest is Bezeq", "the highest month was August"
  const place=placed.exec(tidied),rank=place?[2,3,4,5].find((_,i)=>place[i+1]||place[i+5]):1,anyRank=rank===undefined||amongTop.test(tidied)
  if((top||low)&&!anyRank&&id&&!r.table.gap&&!negation.test(rest)&&!crowned(r,list,joined,spotOf,scope,id,rank!))return bad('top')
  const who=nameTokens.filter(n=>n.field.kind==='text'&&!n.field.own),field=who[0]?.field,own=nameTokens.some(n=>n.field.own),lower=low&&!top
  let peak=false,numerous=false,compares=fault.test(plain)&&!noFault.test(plain)
  if((top||low)&&!negation.test(plain)&&!r.table.gap){
    const counted=/(?:most|fewest|least)(?: often| frequent\p{L}*| common)|\u0001/iu.test(list.map((t,i)=>t.kind==='rows'&&/(?:^| )(?:most|fewest|הרבה|מעט)(?: (?:open|unpaid|paid|outstanding))?$/iu.test(list.slice(Math.max(0,i-2),i).map(x=>x.text).join(' '))?'\u0001':t.text).join(' '))
    numerous=counted
    const alone:Scope={...scope,names:new Map([...scope.names].filter(([i])=>i!==field?.index))},main=mainAmount(r.shape),shown=(x:Exact|undefined)=>list.some(t=>t.kind==='number'&&readings(t).some(n=>near(n,x,false)))
    let first=false
    if(timeTokens.length&&monthly.test(tidied)&&!list.some(t=>t.kind==='rows'&&!t.many)){
      const places=timeTokens.map(t=>[r.season(t.span,false,scope,counted),r.season(t.span,true,scope,counted)]),known=places.every(([a,b])=>a&&b),many=timeTokens.length
      const fine=(x:number[]|undefined,n:number)=>!!x?.some(p=>many>1?p<=many:p===n)
      peak=first=known&&(anyRank||places.every(([a,b])=>top&&fine(a,rank!)||low&&fine(b,rank!)))
      if(known&&!peak&&many===1)return bad('top')
    }else if(field&&who.every(n=>n.field.index===field.index)){
      const row=main&&r.of(scope).sums.find(x=>x.field.index===main.index),is=shown(lower?row?.min:row?.max)
      // "The second largest supplier" is one by its sum, "the second largest invoice" by one row.
      const kind=[...joined.matchAll(topWord),...joined.matchAll(lowWord)].some(m=>{
        const from=spotOf(m),end=from+m[0].trim().split(' ').length,column=(i:number)=>{const t=list[i];return t?.kind==='column'&&t.field.index===field.index}
        return column(end)||list[end]?.kind==='word'&&column(end+1)||/[א-ת]/u.test(m[0])&&(column(from-1)||list[from-1]?.kind==='word'&&column(from-2))
      }),bySum=kind||shown(row?.sum)
      const at=(values:string[])=>[...(top?r.places(field,values,false,alone,counted,!bySum)??[0]:[]),...(low?r.places(field,values,true,alone,counted,!bySum)??[0]:[])]
      if(who.length===1&&!own&&!anyRank&&!(is&&!kind)&&!at(who[0].values).some(p=>p===rank||!p))return bad('top')
      first=who.some(n=>at(n.values).some(p=>p===rank))
    }else if(timeTokens.length)first=true
    // "The largest invoice of Bezeq" is only about Bezeq. "The largest invoice is from Bezeq" is about all.
    const marked=[...nameTokens.filter(n=>!n.field.own),...timeTokens],supers=[...joined.matchAll(topWord),...joined.matchAll(lowWord)].filter(m=>!/^most of /u.test(joined.slice(m.index!).trimStart())).map(spotOf)
    const alike=(n:{at:number})=>{const s:Scope={...scope,...('span' in n?{time:n.span as Span}:{names:new Map([...scope.names,[(n as typeof nameTokens[number]).field.index,merged([n as typeof nameTokens[number]])]])})},f=r.of(s);return f.sums.some(x=>x.field.index===main?.index&&shown(x.sum))||list.some(t=>t.kind==='number'&&!t.money&&integer(t.value)===f.rows.length&&f.rows.length>1)}
    const apart=(n:{at:number})=>supers.some(at=>{
      const between=list.slice(Math.min(at,n.at)+1,Math.max(at,n.at)),before=list[n.at-1]
      if(n.at<at&&before?.kind==='word'&&/^(?:for|at|with|from|of|regarding|in|by|to|during|עבור|אצל|לגבי|של)$/iu.test(before.text))return false
      return between.some(t=>t.kind==='number'||t.kind==='word'&&/^(?:[,:;(–—-]|is|was|are|were|be|been|has|have|had|went|goes?|came|comes?|belongs?|represents?|accounts?|remains?|received|costs?|with|הוא|היא|הם|הן|היה|היתה|הייתה|היו|שייכ\p{L}*|עם)$/iu.test(t.text))
    })
    compares||=first&&marked.some(n=>alike(n)||supers.length>0&&(list.some(t=>t.kind==='column'&&'field' in n&&t.field.index===(n as typeof nameTokens[number]).field.index)||apart(n)))||own&&supers.length>0&&(()=>{
      // "The largest invoice is INV-1049." The items of an invoice are such names too.
      const mine=nameTokens.filter(n=>n.field.own),edges=main&&r.of({...scope,names:new Map([...scope.names].filter(([i])=>i!==field?.index&&!mine.some(n=>n.field.index===i)))}).sums.find(x=>x.field.index===main.index)
      return !!edges&&mine.some(n=>r.of({...nothing,names:new Map([[n.field.index,merged([n])]])}).rows.some(x=>{const v=x.cells[main!.index].number;return !!v&&(top&&compare(v,edges.max!)===0||low&&compare(v,edges.min!)===0)}))
    })()||!nameTokens.length&&[...context.names.values()].some(x=>x.field.own)
  }

  // The numbers. What one sentence says about several names has to fit in one direction: before the numbers or behind them.
  const numbers=list.flatMap((t,at)=>t.kind==='number'?lineAt.has(at)?[]:[{...t,at}]:t.kind==='word'&&numberWords.has(tidy(t.text))&&numberWords.get(tidy(t.text))!>1&&countNoun(list,at)?[{kind:'number' as const,value:exact(numberWords.get(tidy(t.text))!),money:false,text:t.text,at}]:[])
  const nearest=<T extends {at:number}>(items:T[],at:number,behind:boolean)=>{const a=items.filter(x=>x.at<at).at(-1),b=items.find(x=>x.at>at);return behind?b??a:a??b}
  const marks=[...allNames,...flags,...timeTokens,...sided].map(m=>m.at)
  /** Here a new part of the sentence begins, that can speak of other rows. */
  const edge=(i:number)=>{const t=list[i];return t?.kind==='word'&&(/^(?:[,;(–—]|while|whereas|with|including|מתוכ[ןם]|כולל|כאשר|ואילו)$/iu.test(t.text)||/^(?:of|from)$/iu.test(t.text)&&/^(?:which|them|these|those|that)$/iu.test(list[i+1]?.text??''))}
  const amountsOf=numbers.filter(n=>!/%/u.test(n.text+(list[n.at+1]?.text??''))&&(n.money||n.value.scale>0||r.ends.some(e=>e.values.some(x=>compare(size(x),size(n.value))===0)))),all_=r.table.rows.length,some=timeTokens.filter(t=>r.of({names:new Map(),time:t.span}).rows.length<all_)
  const byLine=lineReader(r,list,amountsOf.map(n=>n.at),[...allNames,...some].map(n=>n.at),closed,context.names.size>0||timeTokens.length>0||!!unit.cell,listed&&[...context.names.values()].some(x=>x.field.own))
  // Paid and open are a column here, or the sentence is only about some of the days.
  const lined=r.ends.length>0&&!flags.length&&(!scope.time||!timeTokens.length||r.of({names:new Map(),time:scope.time}).rows.length===all_)&&(r.closing||!context.names.size&&!context.time&&!context.rows&&context.paid===undefined)
  // "Amounts of 540.00, 280.00 and 330.00" are the complete column, and so is "540.00 for the fence, 280.00 for the gate and …" about a list in another language.
  const run=(()=>{
    const main=mainAmount(r.shape),all=r.table.rows.map(x=>main&&x.cells[main.index].number),n=all.length
    if(n<2||n>20||r.table.gap||all.some(x=>!x))return []
    const from=numbers.findIndex((_,i)=>i+n<=numbers.length&&numbers.slice(i,i+n).every((x,k,part)=>readings(x).some(v=>compare(size(v),size(all[k]!))===0)&&(!k||n>2&&!allNames.length||list.slice(part[k-1].at+1,x.at).every(t=>t.kind==='word'&&/^(?:[,&₪$€£]|and|ו)$/iu.test(t.text)))))
    return from<0?[]:numbers.slice(from,from+n)
  })()
  const sums_=calculated(r,list,!allNames.length&&!context.names.size&&!context.time&&!context.rows)
  const fits=(n:typeof numbers[number],behind:boolean):boolean=>{
    const before=list.slice(Math.max(0,n.at-4),n.at),after=list.slice(n.at+1,n.at+4),say=(t:Token|undefined)=>t?.kind==='word'?tidy(t.text):''
    const values=readings(n),whole=integer(n.value),rough=before.some(t=>roughly.test(say(t)))
    // List numbers, "Step 2", and what the person gave.
    if(n.at===0&&/^[.):]$/u.test(say(after[0]))||/^(?:step|part|section|option|point|שלב|חלק|סעיף|אפשרות)$/iu.test(say(before.at(-1))))return true
    if(given.some(g=>values.some(v=>compare(size(v),size(g))===0)))return true
    if(!n.money&&freeNoun.test(say(after[0]))||monthNoun.test(say(after[0]))&&before.some(t=>within.test(say(t))))return true
    if(!n.money&&whole!==undefined&&whole>=1900&&whole<=2100&&r.shape.years.includes(whole))return true
    if(lined&&amountsOf.includes(n)&&!sums_.has(n.at)){
      const fitting=byLine(n.at,x=>values.some(v=>near(v,x,rough)))
      if(fitting!==undefined)return fitting
    }
    if(run.includes(n))return true
    if(footed&&feet.some(x=>x.cells.some(c=>c.number&&values.some(v=>near(v,c.number,rough)))))return true
    const share=percent.test(say(after[0]))||/%/u.test(n.text)
    // A letter can name a fee or a hall number of its own. The line below the letter names them.
    if(share&&letter)return true
    // "VAT 17%" is the name of a line.
    if(share&&r.ends.some(e=>e.titles.some(t=>[...t.matchAll(/(\d+)(?:[.,](\d+))? ?%/gu)].some(([,a,b=''])=>compare(exact(BigInt(a+b),b.length),n.value)===0))&&(' '+tidied+' ').search(e.word)>=0))return true
    if(sums_.has(n.at)){const right=sums_.get(n.at)!;return right&&(!lined||byLine(n.at,x=>values.some(v=>near(v,x,rough)))!==false)}
    // "840.00 (row 2)" has to stand in row 2.
    if(list[n.at+1]?.text==='('&&lineAt.has(n.at+3)&&/^(?:rows?|lines?|ה?שור(?:ה|ות))$/iu.test(list[n.at+2].text)){
      let to_=n.at+3;while(list[to_]&&list[to_].text!==')')to_++
      const mine=list.slice(n.at+3,to_).flatMap((t,i)=>t.kind==='number'&&lineAt.has(n.at+3+i)?r.table.rows.filter(x=>x.id===integer(t.value)):[]),told=[...lineAt].filter(i=>i>n.at&&i<to_).length
      if(told&&mine.length===told){
        const f=r.of({names:new Map(),rows:mine.map(x=>x.id)})
        return whole===told&&!n.money||values.some(v=>f.cells.some(c=>near(v,c,rough))||f.sums.some(x=>near(v,x.sum,rough))||wrong.some(w=>mine.includes(w.row)&&(near(v,w.value,false)||near(v,w.apart,false))))
      }
    }
    let start=n.at,end=n.at
    while(start>0&&list[start-1].kind!=='number'&&!marks.includes(start-1)&&!edge(start-1))start--
    while(end+1<list.length&&!marks.includes(end+1)&&!edge(end+1))end++
    const early=!marks.some(m=>m<n.at),every=list.slice(start,n.at).some(t=>everyWord.test(say(t))||/^ה?(?:tables?|files?|lists?|sheets?|טבלה|קובץ|רשימה|גיליון)$/iu.test(say(t)))||early&&/^(?:in total|altogether|overall)/iu.test(after.map(say).join(' '))
    const nameChoices:(Map<number,{field:Field,values:string[]}>)[]=[new Map(kept(context.names))]
    // "655.00 (Hotel)": what stands in brackets belongs to the amount before them.
    const owner=(at:number)=>{let k=at;while(k>=0&&list[k].text!=='(')if(list[k--].text===')')return;return list[k-1]?.kind==='number'?k-1:undefined}
    for(const i of fields){
      const mine=nameTokens.filter(t=>t.field.index===i&&[undefined,n.at].includes(owner(t.at)))
      if(!mine.length)continue
      const near_=nearest(mine,n.at,behind)!
      const options=[merged([near_]),...(mine.length>1&&numbers.length<mine.length+1?[merged(mine)]:[])]
      const start=nameChoices.splice(0)
      for(const c of start)for(const o of options)nameChoices.push(new Map(c).set(i,o))
    }
    const stateChoices:(Mark|undefined)[]=stated.length?[...new Set([nearest(stated,n.at,false),nearest(stated,n.at,true)]),...(stated.some(m=>tied.includes(m.at))?[undefined]:[])]:[undefined]
    const timeChoices:(Time|undefined)[]=timeTokens.length?[nearest(timeTokens,n.at,false)?.span,nearest(timeTokens,n.at,true)?.span,...(numbers.length===1||enumerated||ranged?[scope.time]:[])]:[context.time]
    const sideChoices:(Scope['side'])[]=sided.length?[...new Set([nearest(sided,n.at,false)?.side,nearest(sided,n.at,true)?.side,...(sided.some(x=>x.side!==sided[0].side)?[undefined]:[])])]:[context.side]
    const scopes:Scope[]=nameChoices.flatMap(names=>stateChoices.flatMap(m=>timeChoices.flatMap(time=>sideChoices.map(side=>({names:new Map([...names,...status(m)]),paid:m?m.yes:context.paid,time,among:context.among,side})))))
    if(every)scopes.push(nothing,context)
    // "The total is 36,554.24, of which 1,567.04 is open": the first number is about all of them.
    else if(early&&edge(end+1)){
      let next=end+1,joined=false
      while(edge(next)){joined||=/^(?:with|including|while|whereas|כולל|ואילו)$/iu.test(say(list[next]));next+=/^(?:of|from)$/iu.test(say(list[next]))?2:1}
      // "There are 73 invoices, and we still owe 1,567.04", but not "There are 73 invoices, and they are not paid".
      joined||=/^(?:(?:and|but|yet)(?! (?:they|these|those|all|none|which|it)(?!\p{L}))|אבל|אך|ו(?!(?:הן|הם|כולן|כולם|כל)(?!\p{L}))\p{L}+)/iu.test(list.slice(next,next+2).map(say).join(' '))&&numbers.some(x=>x.at>next)
      const first=list.find((t,i)=>i>=next&&(t.kind==='number'||marks.includes(i)))
      if(first&&(joined||first.kind==='number'))scopes.push(context)
    }
    if(lines.length)scopes.push({names:new Map(),rows:lines})
    // "The last balance is 5,687.65."
    const running=word(balanceWord)?r.shape.fields.filter(f=>f.role==='balance'&&f.kind==='number'):[]
    if(running.length===1&&!r.table.gap)for(const time of timeChoices){const at=lastBalance(r.table,running[0],r.of({names:new Map(),time}).rows);if(at&&values.some(v=>near(v,at.cells[running[0].index].number,rough)))return true}
    // "For 40 guests", when every row that has a number of guests says 40.
    const counted_=(t:Token|undefined)=>t?.kind==='column'?t.field:t?.kind==='word'&&t.text.length>3?r.shape.fields.find(f=>tidy(f.name)===tidy(t.text)+'s'):undefined
    const beside=[1,-1,-2,-3].flatMap(d=>d===1||list.slice(Math.max(0,n.at+d+1),n.at).every(x=>/^(?:[:]|of|is|was|count|number|הוא|היא)$/iu.test(x.text))?counted_(list[n.at+d])??[]:[]).find(f=>f.kind==='number'&&!f.name.startsWith('\0'))
    if(beside&&!n.money){const all=r.table.rows.flatMap(x=>x.cells[beside.index].number??[]);if(all.length&&all.every(v=>compare(v,n.value)===0))return true}
    // "(empty): 1,359.95 (1 row)", as in the groups of the program.
    if(hollow.test(plain))for(const f of r.shape.fields){const none=r.table.rows.filter(x=>!cellText(x,f.index)).map(x=>x.id);if(none.length)scopes.push({...context,rows:none})}
    const noun=countNoun(list,n.at)
    // "The largest total is 435.75" is not the sum.
    const single_=numbers.length===1&&/(?<!\p{L})(?:largest|highest|biggest|smallest|lowest|average|mean) (?:total|sum|amount)(?!\p{L})|(?<!\p{L})ה?סכום ה(?:גדול|גבוה|קטן|נמוך|ממוצע)(?!\p{L})/iu.test(tidied)
    // "Total 899.90", "VAT of 994.00": the amount has to be one of this column, and without a column it is the main one.
    const columnAt=(i:number)=>{const t=list[i];return t?.kind==='column'&&t.field.kind==='number'&&!t.field.name.startsWith('\0')&&!(t.field.role==='quantity'&&list[i-1]?.kind==='number')&&!/^(?:before|without|excluding|excl|including|incl|with|plus|after|of|and|total|full|whole|overall|final|combined|לפני|ללא|בלי|כולל|עם|אחרי|ו)$/iu.test(say(list[i-1]))&&list[i-1]?.kind!=='column'?t.field:undefined}
    let title=n.at-1;while(/^(?:[:]|of|is|was|are|were|הוא|היא|היו|היה|הי?יתה|של)$/iu.test(say(list[title])))title--
    // "Lunch for 40 guests: 880.00" is no number of guests.
    const own_=list[title],taken=own_?.kind==='column'&&own_.field.whole&&title<n.at-1&&list[title-1]?.kind==='number'
    const behindIt=columnAt(n.at+1),titled=(taken?undefined:columnAt(title))??(list[n.at+2]?.kind!=='number'&&!/^(?:[:=]|of|is|was|הוא|היא)$/iu.test(say(list[n.at+2]))?behindIt:undefined),columnWords=/(?<!\p{L})(?:each|per|units?|pieces?|יחיד(?:ה|ות|ת)|apiece|at|x|before|without|net|plus|tax|vat|gst|price|excl\p{L}*|incl\p{L}*|לפני|ליחידה|כל|מחיר|נטו|מעמ|ללא|כולל)(?!\p{L})|[×*+]/iu.test(tidied)||list.some(t=>t.kind==='column'&&t.field.kind==='number')
    // "We spent 9,600.50" is about "Expenses", also when "Income" stands beside it.
    const pair=flows(r.shape),outIn=(s:string)=>{const out=s.search(outWord)>=0;return out===s.search(inWord)>=0?undefined:out},sideIn=(s:string)=>{const out=outIn(s);return out===undefined?undefined:out?pair?.out:pair?.in},parted=/(?:^| )(?:and|but|while|whereas|[,;]|ו|אבל|אך)(?= |$)/iu
    const k=numbers.findIndex(o=>o.at===n.at),before_=joined.slice(k>0?spots[numbers[k-1].at+1]:0,spots[n.at]).split(parted).at(-1)!,behind_=joined.slice(spots[n.at+1]??joined.length,k+1<numbers.length?spots[numbers[k+1].at]:undefined).split(parted)[0]
    const mainOne=mainAmount(r.shape)??(pair&&(sideIn(before_)??sideIn(behind_)??sideIn(joined)))
    // "We spent 14,900.00" is not true because that is the income. What a customer spent is.
    const gone=pair||titled||r.shape.fields.some(f=>f.role==='paid'||f.role==='customer')?undefined:[[k>0?numbers[k-1].at+1:0,n.at],[n.at+1,numbers[k+1]?.at],[0]].map(([from,to],i)=>{const all=list.slice(from,to).map(t=>t.kind==='word'||t.kind==='rows'?tidy(t.text):'\u0001').join(' ').split(parted),s=i===0?all.at(-1)!:i===1?all[0]:all.join(' ');return outIn(s.replace(outlay,'spent'))}).find(x=>x!==undefined)
    // "645 and 125.10 are 770.10, but it says 761.10": with the main amount beside them the others are clear.
    const meant=(x:Field,whole:Exact|undefined)=>gone!==undefined&&(gone?cameIn(x):wentOut(x))?false:titled?x.index===titled.index||x.index===behindIt?.index:!mainOne||columnWords||x.index===mainOne.index||!pair&&numbers.some(o=>o.at!==n.at&&readings(o).some(v=>near(v,whole,false)))
    const mainSum=(f:Figures)=>f.sums.find(x=>x.field.index===mainOne?.index)?.sum
    const cellOf=(row:Row,v:Exact)=>row.cells.some((c,i)=>{const x=r.shape.fields.find(f=>f.index===i);return near(v,c.number,rough)&&(!x||!amounts(r.shape).some(a=>a.index===i)||x.role==='quantity'&&!titled||meant(x,mainOne&&row.cells[mainOne.index].number))})
    // "All 73 invoices together are 1,567.04": the number of rows says that the amount is about all of them, whatever the sentence before was about.
    const turns=(i:number)=>{const t=list[i];return !t||t.kind==='word'&&(/^(?:[,;–—]|while|whereas|including|but|מתוכ[ןם]|כולל|כאשר|ואילו|אבל|אך)$/iu.test(t.text)||edge(i)&&/^(?:of|from)$/iu.test(t.text))}
    let from=n.at,to=n.at;while(!turns(from-1))from--;while(!turns(to+1))to++
    const each=(f:Field)=>r.of(nothing).distinct.get(f.index)===r.table.rows.length,inside=(at:number)=>at>=from&&at<=to,counts=numbers.filter(x=>{const k=x.at!==n.at&&inside(x.at)&&!x.money&&integer(x.value)!==undefined?countNoun(list,x.at):undefined;return k?.kind==='rows'&&!k.maybe||k?.kind==='column'&&each(k.field)})
    const plainly=!noun||n.money||n.value.scale>0,all=!plainly&&(noun.kind==='rows'||noun.kind==='column'&&each(noun.field))&&/^(?:the|all|these|those|כל)$/iu.test(say(list[n.at-1]))
    if((plainly?counts.length>0:all&&whole===r.table.rows.length)&&counts.every(x=>integer(x.value)===r.table.rows.length)&&!marks.some(inside))scopes.splice(0,scopes.length,nothing)
    return scopes.some(s=>{
      const f=r.of(s)
      if(share){
        const all=r.of(nothing),main=mainAmount(r.shape),of=(x:Figures)=>x.sums.find(y=>y.field.index===main?.index)?.sum,a=of(f),b=of(all)
        const shares=[...(all.rows.length?[divide(exact(f.rows.length*100),all.rows.length,n.value.scale)]:[]),...(a&&b&&b.units>0n&&main?[divide(times(a,exact(100n*10n**BigInt(b.scale))),1,0)].map(x=>divide(x,Number(b.units),n.value.scale)):[])]
        return shares.some(x=>compare(x,n.value)===0)||f.cells.some(c=>values.some(v=>compare(c,v)===0))
      }
      if(whole!==undefined&&!n.money&&!n.value.scale&&noun){
        const listed=noun.kind==='column'||noun.kind==='rows'?new Set(nameTokens.filter(x=>noun.kind==='column'?x.field.index===noun.field.index:x.field.own).flatMap(x=>x.values)).size:0
        if(listed>1&&listed===whole)return true
        if(noun.kind==='column')return f.distinct.get(noun.field.index)===whole
        if(noun.kind==='month')return f.months===whole
        if(noun.kind==='fault')return letter||r.faults().has(whole)
        const pieces=r.shape.fields.find(x=>x.role==='quantity'&&x.kind==='number'),sum=pieces&&f.sums.find(x=>x.field.index===pieces.index)?.sum
        if(f.rows.length===whole||sum&&compare(sum,n.value)===0)return true
        // "8 of 73 rows": the second number is the whole table.
        if(!('maybe' in noun))return every&&whole===r.table.rows.length
      }
      if(!f.rows.length)return false
      // "Bezeq has the most invoices with 13", "invoices (13)"
      if(whole===f.rows.length&&!n.money&&!n.value.scale&&(numerous||list[n.at-1]?.text==='('&&list[n.at-2]?.kind==='rows'))return true
      if(wrong.some(w=>f.rows.length<3&&f.rows.includes(w.row)&&values.some(v=>near(v,w.value,false)||near(v,w.apart,false))))return true
      const single=f.rows.length===1,rowNamed=single||!!s.rows||[...s.names.values()].some(x=>x.field.own)||s.names.size>0&&(list.some(t=>t.kind==='rows')||!sums)
      // "The largest invoice" is the largest of all the rows that the sentence leaves, not any row of it.
      if((top||low)&&!averages&&!peak&&rank===1){
        const around=r.of({...s,names:new Map([...s.names].filter(([,x])=>!x.field.own))})
        if(values.some(v=>around.sums.some(x=>meant(x.field,mainSum(around))&&(top&&near(v,x.max,rough)||low&&near(v,x.min,rough)))))return true
        if(!sums&&single)return false
      }
      return values.some(v=>f.sums.some(x=>meant(x.field,mainSum(f))&&(near(v,x.sum,rough)&&!(single_&&f.rows.length>1&&!s.names.size)&&(sums||single||!averages&&!top&&!low||(s.names.size>0||peak&&!!s.time)&&!averages)||averages&&near(v,x.average,rough)||rank===1&&(top&&near(v,x.max,rough)||low&&near(v,x.min,rough))))||
        averages&&f.months>1&&f.sums.some(x=>meant(x.field,mainSum(f))&&near(v,divide(x.sum,f.months,x.digits),rough))||
        rowNamed&&(!sums||single)&&!top&&!low&&f.rows.length<=200&&f.rows.some(row=>cellOf(row,v)))
    })
  }
  if(!numbers.length)return {ok:true,scope,named,compares}
  const wrong=r.table.gap?[]:rules(r.table).flatMap(x=>x.wrong.map(w=>({...w,apart:add(w.value,times(w.row.cells[x.result.index].number!,exact(-1)))})))
  for(const behind of [false,true])if(numbers.every(n=>fits(n,behind)))return {ok:true,scope,named,compares}
  return bad('number')
}
/** Sums that a text writes out: "4,200.00 + 840.00 = 5,040.00", "17% of 1,387.00 is 235.79". For every number of them: is the sum right?
 * Nothing is said about numbers that the table does not have, and with names in the text (free) only that it is wrong. */
function calculated(r:Reckoner,list:Token[],free:boolean):Map<number,boolean>{
  const out=new Map<number,boolean>(),word=(i:number)=>list[i]?.kind==='word'?tidy(list[i].text)||list[i].text:'',number=(i:number)=>{const t=list[i];return t?.kind==='number'?t.value:undefined}
  const money=(i:number)=>{while(/^[₪$€£]$/u.test(list[i]?.text??''))i++;return i},percent=(i:number)=>/%/u.test(list[i]?.text??'')?i+1:list[i+1]?.text==='%'?i+2:-1
  const op=(i:number)=>/^(?:\+|plus|ועוד)$/iu.test(list[i]?.text??'')?'+':/^(?:[-−–]|minus|less|פחות)$/iu.test(list[i]?.text??'')?'-':/^(?:[×*x]|times|כפול)$/iu.test(list[i]?.text??'')?'x':undefined
  const known=()=>{
    const all=r.of(nothing),have=[...all.cells,...all.sums.map(s=>s.sum),...r.ends.flatMap(e=>e.values)].map(size)
    return (x:Exact)=>have.some(h=>compare(h,size(x))===0)
  }
  let has:ReturnType<typeof known>|undefined
  // "50.39, which is 5% of the “Net” amount (1,007.75)". A share can be rounded, the rate of a tax line is exact.
  for(let i=1;i<list.length;i++){
    const rate=number(i),from=rate?percent(i):-1;if(!rate||from<0||!/^(?:of|on|from|מ|מתוך|של|על)$/iu.test(list[from]?.text??''))continue
    let b=from+1,a=i-1,is=false
    while(b<list.length&&b<from+8&&!number(b)&&!/^[,;.:]$/u.test(list[b].text))b++
    for(;a>=0&&/^(?:is|are|which|that|exactly|equals?|[=,(–—-]|שהם|שהוא|שהיא|שהן|הם|הוא|היא|הן|בדיוק|כלומר)$/iu.test(list[a].text);a--)is||=!/^(?:which|that|exactly|בדיוק|[,(–—-])$/iu.test(list[a].text)
    const whole=number(b),part=a>=0?number(a):undefined
    if(!is||!whole||!part||percent(a)>0||percent(b)>0)continue
    const apart=size(minus(times(size(part),exact(100)),times(rate,size(whole)))),line=r.ends.some(e=>e.values.some(v=>compare(size(v),size(part))===0)&&e.titles.some(t=>/\d ?%/u.test(t)))
    if(compare(apart,line?exact(1):times({units:5n,scale:rate.scale+1},size(whole)))>0)for(const k of [a,i,b])out.set(k,false)
    // The sum says which amount it is a share of.
    else if(line){has??=known();if(has(whole))out.set(b,true)}
  }
  for(let i=0;i<list.length;i++){
    let value=number(i);if(!value)continue
    const used=[i];let at=i+1,terms=1,rate=percent(i)
    if(rate>0){
      const of=/^(?:of|on|from|x|[×*]|מ|מתוך|של|על)$/iu.test(list[rate]?.text??'')?money(rate+1):-1,whole=of>0?number(of):undefined
      if(!whole)continue
      value=times(value,{units:whole.units,scale:whole.scale+2});used.push(of);at=of+1;terms=2
    }
    let sum=value,part=value,sign:'+'|'-'='+',done=exact(0),dash=false
    for(;;){
      while(/^[₪$€£]$/u.test(list[at]?.text??''))at++
      const next=number(at),o=op(at)
      // "1,460.00 -73.00"
      if(next&&next.units<0n){done=sign==='+'?add(done,part):minus(done,part);part=size(next);sign='-';used.push(at++);terms++}
      else if(o&&number(money(at+1))){
        const k=money(at+1),n=number(k)!
        dash||=/^[-−–]$/u.test(list[at].text)
        if(o==='x')part=times(part,n);else{done=sign==='+'?add(done,part):minus(done,part);part=n;sign=o}
        used.push(k);at=k+1;terms++
      }else break
    }
    sum=sign==='+'?add(done,part):minus(done,part)
    if(terms<2)continue
    let to=at;while(/^[()]$/u.test(list[to]?.text??''))to++
    if(!/^(?:=|is|are|equals?|gives?|makes?|comes?|הוא|הם|הן|שווה|יוצא|נותן)$/iu.test(list[to]?.text??''))continue
    const eq=to
    to=money(to+1);while(/^(?:to|ל|exactly|בדיוק)$/iu.test(word(to)))to=money(to+1)
    const result=number(to);if(!result||percent(to)>0)continue
    used.push(to)
    // "Rows 2 – 4 are 1,455.50" is no calculation.
    if(!/^(?:=|equals?|gives?|makes?|שווה|נותן)$/iu.test(list[eq].text)&&(dash||!used.some(k=>k!==to&&(number(k)!.scale>0||size(number(k)!).units>=100n))))continue
    const right=compare(round(sum,result.scale),result)===0
    if(!right)used.forEach(k=>out.set(k,false))
    else if(free){has??=known();if(used.every((k,j)=>rate>0&&!j||terms>1&&op(k-1)==='x'&&integer(number(k)!)!==undefined&&integer(number(k)!)!<1000||has!(number(k)!)))used.forEach(k=>out.set(k,true))}
    i=to
  }
  return out
}
/** Which line below the list a sentence means with an amount: "The subtotal is 380.00, plus VAT of 68.40, and the total due is 448.40."
 * The answer: true when the amount is this line, false when it is another one, nothing when the sentence names none or speaks of the rows.
 * about: the text before the sentence was about some rows. under: the sentence is a line below an item of the list. */
function lineReader(r:Reckoner,list:Token[],amounts:number[],names:number[],closed:(t:Token)=>boolean,about:boolean,under:boolean){
  const said=(i:number)=>{const t=list[i];return t&&t.kind!=='number'?tidy(t.text):''},sign=(i:number)=>list[i]?.kind==='word'?list[i].text:'',rate=(i:number)=>list[i]?.kind==='number'&&/%/u.test(list[i].text+sign(i+1))||sign(i)==='%'
  const not=(i:number)=>/^be$/iu.test(said(i-1))||[1,2,3].some(k=>/^(?:not|never|cannot|\p{L}+n['’]t|(?:is|are|was|were|has|have|had|do|does|did)nt|לא|טרם|אינ\p{L}*)$/iu.test(said(i-k))),joined=(i:number)=>/^(?:ו\p{L}{2}|מה\p{L}{3})/u.test(said(i))
  const main=mainAmount(r.shape),parts=r.ends.filter(e=>e.part),last=r.ends.filter(e=>e.last||r.closing&&e.plain),whole=main&&r.of(nothing).sums.find(x=>x.field.index===main.index)?.sum,listed=[...whole?[whole]:[],...parts.flatMap(e=>e.values)]
  const column=(i:number)=>{
    const t=list[i],w=said(i).replace(/^[בה](?=\p{L}{3})/u,'')
    return t.kind==='column'?t.field.kind==='number':t.kind==='word'&&!!w&&r.shape.fields.some(f=>f.kind==='number'&&(tidy(f.name)===w||tidy(f.name)+'s'===w))
  }
  /** "The total cost" and "the full price" are the total of the table, also when a column is called like that. */
  const full=(i:number)=>/^(?:totals?|overall|full|whole|entire|final|combined)$/iu.test(said(i-1))||/^ה(?:כולל|כוללת|סופי|סופית|מלא|מלאה)$/u.test(said(i+1)),summed=(i:number)=>column(i)&&full(i)&&!/^(?:columns?|values?|entries)$/iu.test(said(i+1))
  // "Total excl. VAT", as the table writes it, is this line and no other one. inner: its words before the last one.
  const names_=r.ends.flatMap(e=>e.titles.map((title,k)=>({end:{...e,values:[e.values[k]],titles:[title]},words:tidy(title.replace(/\d+(?:[.,]\d+)? ?%/gu,' ')).split(' ').filter(w=>w)}))).filter(x=>x.words.length>1).sort((a,b)=>b.words.length-a.words.length)
  const written=new Map<number,End>(),inner=new Set<number>()
  list.forEach((_,i)=>{
    if(!inner.has(i)&&!written.has(i))for(const x of names_){
      const at:number[]=[],is=(w:string)=>w===x.words[at.length]||!at.length&&w.endsWith(x.words[0])&&/^[והבשל]{1,2}$/u.test(w.slice(0,-x.words[0].length))
      for(let k=i;k<list.length&&at.length<x.words.length;k++)if(is(said(k)))at.push(k);else if(!at.length||!rate(k)&&!/^[(). %]$/u.test(sign(k)))break
      if(at.length===x.words.length){at.slice(0,-1).forEach(k=>inner.add(k));written.set(at.at(-1)!,x.end);return}
    }
  })
  const label=(i:number):Label|undefined=>{
    const t=list[i],own=written.get(i)
    if(inner.has(i)||!said(i))return
    if(own)return {ends:[own],list:false,whole:false,strong:true,wide:meaning(i)}
    if(t.kind!=='name')return meaning(i)
    const ends=closed(t)?r.ends.filter(e=>t.values.every(v=>e.titles.includes(v))):[],strong=!ends.some(e=>e.last||e.plain)
    return ends.length?{ends:ends.map(e=>({...e,values:e.values.filter((_,k)=>t.values.includes(e.titles[k]))})),list:false,whole:false,strong,wide:{ends,list:ends.some(e=>e.part),whole:false,strong}}:undefined
  }
  const meaning=(i:number):Label|undefined=>{
    const w=said(i)
    // "בסך 712.15" is only "of 712.15", and "balance due" is one name.
    if(w==='בסך'&&!/^הכו?ל$/u.test(said(i+1))||openWord.test(w)&&!restWord.test(w)&&restWord.test(said(i-1)))return
    // "התקבל מחיבור" is where an amount comes from, and nothing that came in.
    if(/^[וש]{0,2}(?:התקבלו?|מתקבלת?)$/u.test(w)&&/^(?:מ|מ\p{L}{2,}|על|כתוצאה|לאחר|אחרי|בחישוב|כאשר)$/u.test(said(i+1)))return
    let k=i+1;while(/^(?:amounts?|sum|price|הכולל|כולל|הכל|הכול)$/iu.test(said(k)))k++
    if(/^ה?(?:sub(?:-?(?:total|sum)s?)?|net|ביניים|נטו)$/iu.test(w)||wholeWord.test(w)&&halfWord.test(said(k)))return {ends:parts,list:true,whole:false,strong:true}
    // "The total of the items" is the sum of the list.
    if(wholeWord.test(w)&&/^(?:of|for|across|in|over|של|על|עבור|ב)$/iu.test(sign(k))){
      let to=k+1,count=false;while(/^(?:all|the|your|our|these|those|every|each|item|of|ה|כל)$/iu.test(sign(to))||numberWords.has(said(to))||list[to]?.kind==='number'&&!amounts.includes(to)){const n=list[to];count||=(n.kind==='number'?integer(n.value):numberWords.get(said(to)))===r.table.rows.length;to++}
      if(count||listWord.test(list[to]?.text??'')||listWord.test(said(to-1)))return {ends:last,list:true,whole:true,strong:false,rows:/^(?:totals?|sums?|amounts?|prices?|values?)$/iu.test(said(to+1))?to+1:to}
    }
    // "The sum of what is left"
    if(wholeWord.test(w)&&/^(?:of|של)$/iu.test(sign(k))){let to=k+1;while(/^(?:the|what|your|our|is|was|ה|ש)$/iu.test(sign(to)))to++;if(openWord.test(said(to))&&r.ends.some(e=>e.word===openWord))return}
    if(/^(?:final|overall|full|entire|combined)$/iu.test(w)&&/^(?:amount|price|sum|cost|charge|figure|bill|invoice)$/iu.test(said(i+1)))return last.length?{ends:last,list:false,whole:true,strong:false}:undefined
    // "Total fees" are those of the column "Fee".
    if(costWord.test(w)||summed(i))return last.length?{ends:last,list:true,whole:true,strong:false,cost:!(summed(i)&&/s$/iu.test(w)&&!r.shape.fields.some(f=>tidy(f.name)===w))}:undefined
    // "The outstanding invoice" is an invoice.
    if(/^(?:open|outstanding|unpaid)$/iu.test(w)&&list[i+1]?.kind==='rows')return
    const hits=r.ends.filter(e=>(!e.plain||r.closing)&&(e.word===openWord&&cameWord.test(w)&&not(i)||e.word.test(w)&&!(e.word===cameWord&&not(i)))),only=wholeWord.test(w),either=paymentWord.test(w)&&asking.test(list.slice(0,i+2).map(t=>t.text).join(' '))
    // "Sum: 4,200.00" is the line "Sum", when "Altogether" stands below it. "The balance" is not "Total due".
    const mine=hits.length>1?hits.filter(e=>e.titles.some(t=>tidy(t)===w)):[],left=hits.length>1&&restWord.test(w)?hits.filter(e=>e.below):[]
    if(mine.length&&mine.length<hits.length&&!/^(?:of|for|amounts?|sum|price|של|על|הכולל|הכל|הכול|ה?כולל)$/iu.test(said(i+1)))return {ends:mine,list:false,whole:false,strong:true,wide:{ends:hits,list:false,whole:only,strong:false}}
    const ends=either?r.ends.filter(e=>e.word===openWord||e.word===cameWord):left.length?left:hits.length||!only?hits:last
    return ends.length?{ends,list:false,whole:only||either,strong:!only&&!either&&(!openWord.test(w)||restWord.test(w))}:undefined
  }
  const labels=list.map((_,i)=>label(i)),amount=(i:number)=>amounts.includes(i),stops=(i:number)=>nextPart.test(sign(i))&&!(/^(?:לכן|therefore|thus|hence)$/iu.test(sign(i))&&verbWord.test(sign(i-1)))&&!(/^[–—-]$/u.test(sign(i))&&(amount(i+1)||rate(i+1)||/^[₪$€£]$/u.test(sign(i+1))))
  // "The total after discount and VAT": both words stand beside it, unless one of them has an amount of its own.
  // with: the total holds these lines. without: it does not. rest: it is what is left after a payment.
  const beside=new Set<number>(),loose=new Set<number>(),phrases:{at:number,end:number,own:boolean,kind:'with'|'without'|'rest'}[]=[]
  labels.forEach((l,i)=>{for(let k=i+1;l?.rows&&k<=l.rows;k++)beside.add(k)})
  list.forEach((_,i)=>{
    const w=said(i)
    if(!besideWord.test(w)||inner.has(i)||w==='הכולל'&&said(i+1)!=='לתשלום'&&/^[ובלמ]{0,2}ה?(?:סכום|מחיר|סך|עלות)$/u.test(said(i-1))&&!labels[i+1]?.ends.some(e=>!e.last&&e.word!==cameWord&&e.word!==openWord))return
    let end=-1
    for(let k=i+1;k<list.length&&(labels[k]&&!(labels[k]!.whole&&end>=0&&!/^(?:and|or|ו|או|&)$/iu.test(sign(k-1)))||rate(k)||besideFill.test(sign(k))||k===i+1&&/^(?:in|ex)clusive$/iu.test(w)&&sign(k)==='of');k++)if(labels[k])end=k
    if(end<0)return
    let next=end+1;while(rate(next)||/^(?:at|[().])$/iu.test(sign(next))||/^(?:of|של)$/iu.test(sign(next))&&rate(next+1))next++
    let from=i-1;while(from>=0&&!amount(from)&&!stops(from)&&!labels[from]?.whole&&!labels[from]?.list&&!labels[from]?.wide)from--
    const titled=from>=0&&!amount(from)&&!!labels[from],mine=/^(?:of|של|בסך|בגובה)$/iu.test(sign(next))||(amount(next)||/^(?::|amounting|being|is|was|הוא)$/iu.test(sign(next)))&&!titled
    for(let k=i;k<=end;k++)if(!(mine&&k===end))beside.add(k)
    const {ends}=labels[end]!,money=ends.every(e=>e.word===cameWord||e.word===openWord),off=ends.some(e=>likeWords[1].test(e.word.source.replace(/^.*?\{0,2\}(?:\(\?:)?(\p{L}+).*$/u,'$1')))
    const kind=money?/^(?:after|אחרי|לאחר)$/iu.test(w)||lessWord.test(w)?'rest':undefined:/^(?:plus|בתוספת)$/iu.test(w)&&amount(i-1)?'without':addedWord.test(w)||lessWord.test(w)&&off?'with':'without'
    // "A total including GST of 1,584.00": the total or the GST. "With VAT of 68.40" only adds one more line.
    if(mine&&labels[i-1]?.whole)loose.add(end)
    if(kind&&(!mine||labels[i-1]?.whole||!/^(?:with|plus|עם|בתוספת)$/iu.test(w)))phrases.push({at:i,end,own:mine,kind})
  })
  // "1,112.15 (VAT included)"
  labels.forEach((l,i)=>{let k=i+1;while(rate(k)||/^(?:is|[()])$/iu.test(sign(k)))k++;if(l&&/^(?:included|inclusive|כלול)$/iu.test(said(k))&&sign(k+1)!=='of')beside.add(i)})
  // "Paid: 400.00 Balance due: 712.15": the second word belongs to the second amount.
  const leads=(i:number)=>{let k=i+1;while(/^(?:is|are|was|were|of|to|at|[:=(₪$€£–—-]|הוא|היא|של|על)$/iu.test(sign(k)))k++;return amount(k)}
  const flat=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim(),titles_=new Set(r.ends.flatMap(e=>e.titles.map(flat)))
  const left=(at:number)=>{
    const found:Label[]=[];let from=at-1
    // "- Net, 1,007.75" is a line as the table writes it.
    if(sign(from)===','&&titles_.has(flat(list.slice(0,from).map(t=>t.text).join(' '))))from--
    for(;from>=0&&!amount(from);from--){
      const l=beside.has(from)?undefined:labels[from]
      // "The remaining budget" is not the budget.
      if(l&&!(openWord.test(said(from-1))&&list[from-1].kind==='word'&&!l.ends.some(e=>e.word===openWord)&&!stops(from-1)))found.push(loose.has(from)?{...l,strong:false}:l)
      if(!beside.has(from)&&(stops(from)||joined(from)))break
    }
    return {found,from}
  }
  const right=(at:number)=>{
    const found:Label[]=[];let to=at+1
    for(;to<list.length&&!amount(to);to++){
      if(beside.has(to))continue
      if(to===at+1&&/^[–—,-]$/u.test(sign(to))&&/^(?:that|this|which|זה|זאת|זהו|זוהי|שזה|שהוא|שהיא)/iu.test(said(to+1)))continue
      if(stops(to)||joined(to)||/^(?:includ\p{L}*|contain\p{L}*|כולל\p{L}*)$/iu.test(said(to))||to===at+1&&/^(?:of|מתוך)$/iu.test(said(to)))break
      const l=labels[to];if(l&&!leads(to))found.push(l)
    }
    return {found,to}
  }
  return (at:number,is:(x:Exact)=>boolean):boolean|undefined=>{
    const l=left(at),q=right(at),text=' '+list.slice(l.from+1,q.to).map(t=>t.kind==='number'?'0':tidy(t.text)).join(' ')+' ',isEnd=(e:End)=>e.values.some(is),isList=listed.some(is),isRows=whole?is(whole):isList
    let before=at-1;while(before>=0&&!amount(before))before--
    let after=at+1;while(after<list.length&&!amount(after))after++
    // A row or an item of the list has its own amounts.
    if(names.some(i=>i>before&&i<q.to))return
    if([averageWord,topWord,lowWord].some(p=>text.search(p)>=0))return r.ends.some(e=>isEnd(e)&&averageWord.test(' '+e.titles.map(tidy).join(' ')+' '))||undefined
    // "The sum of “Total”" and "the “Total” column" are the rows.
    for(let i=l.from+1;i<at;i++)if(column(i)&&!summed(i)){
      let k=i-1;while(/^(?:the|all|every|each|columns?|ה|כל|ה?עמוד(?:ה|ת)?|ה?טור)$/iu.test(sign(k)))k--
      const of=/^(?:of|in|for|של|ב)$/iu.test(sign(k))||/^ב/u.test(said(i));if(of&&/^(?:of|in|for|של|ב)$/iu.test(sign(k)))k--
      while(/^(?:הכולל|total|amounts?|values?)$/iu.test(said(k))&&k>0&&wholeWord.test(said(k-1)))k--
      // "The repair will cost 712.15"
      if(costWord.test(said(i))&&!of)continue
      if(list[i].kind==='column'||of&&(wholeWord.test(said(k))||/^sums?$/iu.test(said(k)))||/^(?:columns?|values?|amounts?|entries)$/iu.test(said(i+1))&&/^(?:sums?|totals?|adds?)$/iu.test(said(i+2)))return
    }
    let found=[...l.found,...q.found],own=l.found,low=l.from
    if(!found.length){
      let k=at-1;while(k>=0&&verbWord.test(sign(k)))k--
      // "The total after a discount of 115.00 is 1,242.00": the word stands before the other amount.
      if(k>=0&&amount(k)){const x=left(k);found=own=x.found.slice(1);low=x.from}
      // "The amount due, as stated in the table, is 712.15"
      else if(k<at-1&&sign(k)===','){let from=k-1;while(from>=0&&sign(from)!==',')from--;if(from>0){const x=left(from);found=own=x.found;low=x.from}}
    }
    // "The difference between paid and open" is neither of them.
    if(differs.test(text)){const said=[...l.found,...q.found].flatMap(x=>x.ends.flatMap(e=>e.values)),all=said.length>1?said:[...listed,...r.ends.flatMap(e=>e.values)];return r.ends.some(e=>isEnd(e)&&e.titles.some(t=>differs.test(t)))||labels.some((x,i)=>!!x&&!x.whole&&i>at&&i<after&&x.ends.some(isEnd))||all.some(a=>all.some(b=>is(add(a,times(size(b),exact(-1))))))}
    if(!found.length){
      // "Please transfer 712.15" is the balance without its name. Anything else needs a word for it, even behind a comma.
      const far=labels.filter((x,i):x is Label=>!!x&&i>before&&i<after&&!beside.has(i))
      return !about&&!names.length&&r.closing&&r.ends.some(e=>isEnd(e)&&(e.last||e.plain||e.word===openWord||far.some(x=>x.ends.some(y=>y.word===e.word&&y.values.some(is)))))||undefined
    }
    // "- Waiters:" and below it "Total: 300.00"
    if(under&&found.every(x=>x.whole))return
    // "Without VAT, the total is 380.00", "the total is 380.00, excluding VAT"
    const inside=(i:number)=>phrases.some(p=>p.at<=i&&p.end>=i),ends_=(i:number)=>i<0||i>=list.length||amount(i)||(stops(i)||joined(i))&&!inside(i)
    let high=at+1;while(!ends_(high))high++
    if(sign(low)===','){let from=low-1;while(!ends_(from))from--;if(phrases.some(p=>p.at===from+1))low=from}
    high=/^[,(]$/u.test(sign(high))?phrases.find(p=>p.at===high+1&&!p.own)?.end??high:high
    // "The work costs 4,200.00, plus 840.00 for tax"
    const listed_=listWords.test(list.slice(before+1,after).map(t=>t.text).join(' '))||list.some((t,i)=>i>before&&i<after&&t.kind==='column'&&t.field.kind==='text'&&(t.many||/^(?:for|of|של)$/iu.test(sign(i-1))||/^(?:for|of)$/iu.test(sign(i-2))))
    const adds=after<list.length&&!list.slice(at+1,after).some(t=>/^(?:includ\p{L}*|incl|contain\p{L}*|which|ה?כולל\p{L}*|מתוכ\p{L}*)$/iu.test(t.text))&&[...left(after).found,...right(after).found].some(x=>!x.whole&&x.ends.every(e=>!e.last&&!e.plain&&e.word!==cameWord&&e.word!==openWord))
    // "The total is 4,200.00 plus 840.00 tax": what is still to be added is not in it.
    const plus=adds&&after-at<4&&/^(?:plus|\+|בתוספת|ועוד)$/iu.test(sign(after-1))
    const kinds=new Set(phrases.filter(p=>p.at>low&&p.at<=high).map(p=>p.kind)),fits=(y:Label):boolean=>{const x=kinds.size&&y.wide||y;return plus&&x.whole?isList||r.ends.some(e=>isEnd(e)&&!e.last):!x.whole?x.ends.some(isEnd)||x.list&&isList:kinds.has('rest')?r.ends.some(e=>e.word===openWord&&isEnd(e)):kinds.has('without')?!kinds.has('with')&&isList:kinds.has('with')?x.ends.some(isEnd):x.rows?isRows:x.ends.some(isEnd)||x.list&&(x.whole?isRows&&(!x.cost||listed_||adds):isList)}
    const good=found.filter(fits)
    // "We still owe a total of 712.15"
    const sum=labels.map((x,i)=>x?.whole&&i>low&&i<at&&!beside.has(i)?i:-1).filter(i=>i>=0).at(-1)??-1
    if(good.length&&good.every(x=>x.whole)&&!kinds.size&&list.some((_,i)=>i>=low&&i<sum&&!beside.has(i)&&!!labels[i]&&openWord.test(said(i)))&&r.ends.some(e=>e.word===openWord)&&!r.ends.some(e=>e.word===openWord&&isEnd(e)))return false
    // "Total paid" is what was paid, and "a paid amount" too, whatever stands before it.
    if(good.length&&!(good.every(x=>x.whole)&&found.some(x=>x.strong&&!good.includes(x)))&&!(own[0]?.strong&&!good.includes(own[0])))return true
    // "Consulting: 14 hours, total 1,330.00" is an item of the list, but the amount of another line below it is not.
    const known=isList||r.ends.some(e=>!e.part&&isEnd(e))
    if(!r.closing||!known&&(names.length||about&&found.every(x=>x.whole)))return
    return isList&&!kinds.has('with')&&found.every(x=>x.whole)&&listed_
  }
}
/** "The largest invoice is INV-1049", "INV-1049 and INV-1013 are the two largest": are these documents the largest ones?
 * Only documents that the sentence ties to the word are compared, not every one that it names. */
function crowned(r:Reckoner,list:Token[],joined:string,spotOf:(m:RegExpMatchArray)=>number,scope:Scope,id:Field,rank:number):boolean{
  const main=mainAmount(r.shape),mine=(t:Token|undefined):t is Token&{kind:'name'}=>t?.kind==='name'&&t.field.index===id.index,text=(i:number)=>list[i]?.kind==='word'?list[i].text:''
  const link=/^(?:[,:;(–—-]|is|are|was|were|be|the|an?|our|my|this|that|of|for|from|at|in|with|by|on|to|no|nr|numbers?|single|one|ones|amounts?|value|open|unpaid|paid|outstanding|namely|followed|then|הוא|היא|הם|הן|היה|היתה|הייתה|היו|של|ה|ב|מ|ל|על|עם|את|מספר|מס|סכום|בסך|פתוח\p{L}*|שולמ\p{L}*|ואחרי\p{L}*)$/iu
  return [...[...joined.matchAll(topWord)].map(m=>({m,low:false})),...[...joined.matchAll(lowWord)].map(m=>({m,low:true}))].every(({m,low})=>{
    const at=spotOf(m),end=at+m[0].trim().split(' ').length,hebrew=/[א-ת]/u.test(m[0])
    // What is large: an invoice, or a supplier with all of its invoices.
    const near_=hebrew?[...list.slice(Math.max(0,at-2),at)].reverse():list.slice(end,end+3),noun=near_.find(t=>t.kind!=='word'||/^[(:,;]$/u.test(t.text))
    if(noun?.kind==='name'&&!mine(noun)||noun?.kind==='time'||noun?.kind==='column'&&noun.field.index!==id.index&&noun.field.kind!=='number')return true
    const by=noun?.kind==='column'&&noun.field.kind==='number'?noun.field:main
    if(!by||(!noun||noun.kind==='word')&&list.some(t=>t.kind==='name'&&!mine(t)))return true
    const tied:(Token&{kind:'name'})[]=[]
    for(let k=end;k<list.length;k++){
      const t=list[k]
      if(mine(t)){
        // "…, and INV-1057 is still open" begins something new.
        if(!(list[k-1]?.kind!=='word'&&!mine(list[k-1])||/^(?:is|are|was|were|by|no|nr|numbers?|[:(–—-]|הוא|היא|הם|הן|היה|היתה|הייתה|היו|מספר)$/iu.test(text(k-1)))&&/^\p{L}/u.test(text(k+1))&&!/^(?:and|or|with|for|from|at|of|in|on|ו|עם|של|ב|מ|על)$/iu.test(text(k+1)))break
        tied.push(t);continue
      }
      if(t.kind==='word'?!link.test(t.text)&&!(tied.length&&/^(?:and|or|&|ו)$/iu.test(t.text)):false)break
    }
    if(!tied.length){
      let k=at-1,verb=''
      for(;k>=0;k--){
        const t=list[k]
        if(mine(t)){tied.push(t);if(/^(?:is|was|הוא|היא|היה|היתה|הייתה)$/iu.test(verb))break;continue}
        if(t.kind==='word'&&/^(?:is|was|are|were|הוא|היא|הם|הן|היה|היתה|הייתה|היו)$/iu.test(t.text)){if(tied.length)break;verb=t.text}
        if(t.kind==='word'&&!link.test(t.text)&&!(/^(?:and|or|&|ו|\))$/iu.test(t.text)&&(tied.length||t.text===')')))break
      }
      if(!verb&&!/^[,:(–—-]$/u.test(text(at-1))&&!mine(list[at-1]))return true
    }
    if(!tied.length)return true
    const value=(x:Row)=>x.cells[by.index].number,rows=r.of({...scope,names:new Map([...scope.names].filter(([i])=>i!==id.index))}).rows.filter(value).sort((a,b)=>compare(value(a)!,value(b)!)*(low?1:-1))
    if(!rows.length)return true
    const last=value(rows[Math.min(rows.length,rank-1+tied.length)-1])!,first=value(rows[Math.min(rows.length,rank)-1])!
    return tied.every(t=>rows.some(x=>t.values.some(v=>sameName(v)===sameName(cellText(x,id.index)))&&compare(value(x)!,last)*(low?-1:1)>=0&&compare(value(x)!,first)*(low?-1:1)<=0))
  })
}
type Noun={kind:'rows',maybe?:boolean}|{kind:'month'}|{kind:'fault'}|{kind:'column',field:Field}
/** What a whole number counts: "8 open invoices", "6 suppliers", "8 of 73 are paid". */
function countNoun(list:Token[],at:number):Noun|undefined{
  const after=list.slice(at+1,at+5)
  for(const t of after){
    // "Two issues in the invoices" does not count invoices.
    if(t.kind==='rows'){
      // "4,200 (row 2)" is an amount and its row.
      if(t!==after[0]&&/^(?:row|line|ה?שורה)$/iu.test(t.text)&&list[at+2+after.indexOf(t)]?.kind==='number')return
      return t!==after[0]&&/^[בל]/u.test(t.text)?undefined:{kind:'rows'}
    }
    // "3 product rows"
    if(t.kind==='column'&&!t.many&&after[after.indexOf(t)+1]?.kind==='rows')continue
    if(t.kind==='column')return t.many&&t.field.kind==='text'?{kind:'column',field:t.field}:undefined
    // "5 credit notes", "12 chairs"
    if(t.kind==='name'&&t===after[0]&&!t.field.own&&!parties.includes(t.field.role!))return {kind:'rows'}
    if(t.kind!=='word')break
    if(monthNoun.test(t.text))return {kind:'month'}
    if(faultNoun.test(t.text))return {kind:'fault'}
    if(/^(?:each|apiece)$/iu.test(t.text))return {kind:'rows',maybe:true}
    if(/^(?:in|from|with|for|on|at|about|that|which)$/iu.test(t.text))break
    if(/^(?:of|are|were|is|מתוך|הן|הם|היו)$/iu.test(t.text))return {kind:'rows'}
    if(/^[^\p{L}]+$/u.test(t.text)&&!/^["'“”״(*]$/u.test(t.text))break
  }
  if(/^ *(?:\p{L}+ )?(?:(?:still|already|עוד|עדיין|כבר) )?(?:(?:(?:is|are|was|were) )?(?:marked|listed|recorded|registered|shown) (?:as )?|(?:מסומנ|רשומ|מופיע|מוגדר)\p{L}* (?:כ )?)?["“”'(]? ?(?:open|unpaid|paid|outstanding|settled|not|לא|טרם|פתוח\p{L}*|שול[מם]\p{L}*|עדיין)(?!\p{L})/iu.test(list.slice(at+1,at+7).map(t=>t.kind==='word'?t.text:'\u0001').join(' ')))return {kind:'rows'}
  // "A guest count of 40", "Number of guests: 40"
  const near=list.slice(Math.max(0,at-4),at),number=near.findIndex(t=>t.kind==='column'&&t.field.kind==='number'),count=near.findIndex(t=>/^count$/iu.test(t.text)),counted=near[count-1]
  if(number>=0&&(near[number-1]?.text==='of'&&/^number$/iu.test(near[number-2]?.text??'')||/^ה?מספר$/u.test(near[number-1]?.text??''))||counted&&(counted.kind==='column'||counted.kind==='word'&&!/^(?:the|a|an|this|that|total|overall|full|final|exact|right|correct|row|line|record|entry)$/iu.test(counted.text)))return
  const before=list.slice(Math.max(0,at-5),at).map(t=>t.kind==='rows'&&t.many?'\u0001':t.kind==='word'?t.text.toLowerCase():'').join(' ')
  if(/(?:number of|count|how many|מספר|כמות)[^.]*$/iu.test(before))return {kind:'rows'}
  // "Invoices: 73" and "Invoices not paid: 8", but also "Invoices: 36,554"
  return /\u0001[^.;|()]*[:=] *$/u.test(before)?{kind:'rows',maybe:true}:undefined
}

const currencies:[RegExp,RegExp][]=[
  [/\$|\bUSD\b|dollar|דולר/iu,/\\?\$\s?(?=\d)|(?<=\d)\s?(?:\\?\$|(?:US )?dollars?\b|USD\b|דולר(?:ים)?)|\bUSD ?(?=\d)|\s?\((?:\\?\$|USD)\)/giu],
  [/€|\bEUR\b|euro|[אי]ורו/iu,/€\s?(?=\d)|(?<=\d)\s?(?:€|euros?\b|EUR\b|[אי]ורו)|\bEUR ?(?=\d)|\s?\((?:€|EUR)\)/giu],
  [/£|\bGBP\b|pound|פאונד|ליר/iu,/£\s?(?=\d)|(?<=\d)\s?(?:£|GBP\b|pounds?\b)|\bGBP ?(?=\d)|\s?\((?:£|GBP)\)/giu],
  [/₪|\b(?:ILS|NIS)\b|shekel|שקל|ש["״]?ח|[א-ת]{3}/iu,/₪\s?(?=\d)|(?<=\d)\s?(?:₪|ILS\b|NIS\b|shekels?\b)|\b(?:ILS|NIS) ?(?=\d)|\s?\((?:₪|ILS|NIS)\)/giu]]
/** The text without a currency that neither the table nor the person has named. known: everything that they gave. */
export const withoutForeignMoney=(text:string,known:string)=>currencies.reduce((s,[named,sign])=>named.test(known)?s:s.replace(sign,''),text)
/** The figures of a contract or a letter beside the table. 1.250 can be one thing or the other. */
const printed=(s:string):Exact[]=>[...new Set(s.match(/\d(?:[\d.,']*\d)?/gu))].flatMap(x=>{
  const tail=x.length-1-Math.max(x.lastIndexOf('.'),x.lastIndexOf(',')),digits=x.replace(/\D/gu,''),whole=exact(BigInt(digits))
  return tail===x.length?[whole]:tail===3?[whole,exact(BigInt(digits),3)]:[exact(BigInt(digits),tail)]
})
const stripped=(s:string)=>s.replace(/\[S\d+\]/gu,'').replace(/[*_`~]+/gu,'').replace(/\\([$()[\]])/gu,'$1').replace(/([₪$€£]) ?[-−–] ?(?=\d)/gu,'-$1')
const tableLine=(l:string)=>/^\s*\|.*\|\s*$/u.test(l),rule=(l:string)=>/^\s*\|?[\s:|-]+\|[\s:|-]*$/u.test(l)&&l.includes('-')
const greeting=/^\s*(?:(?:dear|hi|hello|to|subject|re|for|attention|attn)(?![\p{L}])|(?:שלום|לכבוד|אל|נושא|הנדון|היי|ל[\p{L}]+ (?:שלום|היקר\p{L}*))(?!\p{L}))/iu
const itemLine=/^(\s*)(?:[-*•–]|\d{1,2}[.)])\s+/u
/** The sentence speaks of the one before it. */
const refers=/^[\s"'“”„״(*_]*(?:(?:this|these|those|that|they|both|it)(?!\p{L})(?! (?:report|letter|e-?mail|message|document|table|summary|overview|text|is (?:recommended|important|worth|best|possible|good|advisable|helpful|useful|necessary))(?!\p{L}))|(?:זה|זאת|זו|אלה|אלו|הם|הן|שניהם|שתיהן|כך)(?!\p{L}))/iu
/** It speaks of somebody in the sentence before: "the average of its invoices". */
const theseRows=/(?<!\p{L})(?:this|these|those|that) (?:[\p{L}\d]+ )?(?:rows?|items?|lines?|entries|services?|products?|positions?)(?!\p{L})/giu
const itsOwn=/(?<!\p{L})(?:its|their|his|her|them|they|it|these|those|שלה|שלו|שלהם|שלהן|אצלה|אצלו|אצלם|מתוכן|מתוכם)(?!\p{L})/iu
const theseDays=/(?<!\p{L})(?:this|these|those|that) (?:months?|periods?|years?|quarters?|weeks?|days?|times?|dates?)(?!\p{L})/giu
/** left: how many parts were left out. confirmed: how many parts with a number fit the table. */
export type Checked={text:string,left:number,why:string[],confirmed:number}
/** More than a greeting or a heading. */
export const useful=(s:string)=>s.replace(/^\s*#.*$/gmu,'').replace(/[^\p{L}]/gu,'').length>40
/** The text without the parts whose numbers do not fit any of the tables. */
export function checkedText(text:string,tables:Table[],given:Exact[],letter:boolean,relevant:(unit:Unit)=>boolean,now=new Date(),asked:Scope[][]=[],wanted:(Scope|undefined)[]=[]):Checked{
  // "Bill 2026-114" is the name of the file, and neither a year nor an amount.
  const titles=[...new Set(tables.map(t=>t.file.replace(/\.[a-z]+$/iu,'').trim()))].filter(s=>/\d/u.test(s.replace(/(?<!\d)(?:19|20)\d\d(?![-/\d])/gu,''))).map(s=>new RegExp('(?<![\\p{L}\\p{N}])'+s.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')+'(?![\\p{L}\\p{N}])','giu'))
  const readers=tables.map(t=>new Reckoner(t,now)),why:string[]=[],base=readers.map((_,k)=>wanted[k]??nothing);let left=0,confirmed=0
  // open: the rows before a sentence that set somebody against all the others. The next sentence can be about them again.
  const test=(raw:string,context:Scope[],listed=false,earlier?:Scope[],quiet=false,above=context,open:(Scope|undefined)[]=[]):{ok:boolean,scopes:Scope[],open:(Scope|undefined)[]}=>{
    const plain=titles.reduce((t,p)=>t.replace(p,' '),stripped(raw)),units=readers.map(r=>({text:plain,tokens:numbered(tokens(plain,r.shape,now),r.shape)}))
    if(!units.some(relevant))return {ok:true,scopes:context,open}
    const own_=itsOwn.test(stripped(raw).replace(theseRows,'')),number=units.some(u=>u.tokens.some(t=>t.kind==='number'))
    // The rows of the text before it, those that the person asked about, and those of the person that a letter is for.
    const read=readers.map((r,i):Read&{wide?:boolean}=>{
      const own=readUnit(r,units[i],context[i],given,letter,base[i],listed)
      if(own.ok||own.why!=='number')return own
      // "1007, 1019 and 1052 are open. Together they are ...": they are these three.
      if(itsOwn.test(stripped(raw).replace(theseDays,'').replace(theseRows,''))&&!own.named&&context[i]!==base[i]&&[...context[i].names].some(([k,n])=>n.values.length>1&&base[i].names.get(k)!==n))return own
      // "The smallest was in February. Unpaid amounts came to ...": the month belongs to the sentence before.
      if((own.named||own.flagged)&&context[i].time!==above[i].time){const x=readUnit(r,units[i],{...context[i],time:above[i].time},given,letter,base[i],listed);if(x.ok)return x}
      if(open[i]&&!own_){const x=readUnit(r,units[i],open[i],given,letter,base[i],listed);if(x.ok)return {...x,wide:true}}
      // Somebody else than in the request is named, or "all 73 invoices": then the sentence says itself what it speaks of.
      // Not so in "Bezeq has 13 of them" and "Bezeq has 13 invoices over 900", when the request was about those over 900.
      const list=units[i].tokens,values=list.flatMap(t=>t.kind==='number'?[t.value]:[]),tied=!!base[i].among&&(own_||values.some(v=>given.some(g=>compare(size(v),size(g))===0))),said=list.some((t,k)=>t.kind==='number'&&!t.money&&countNoun(list,k)?.kind==='rows'),ranked=[topWord,lowWord].some(p=>(' '+tidy(stripped(raw))+' ').search(p)>=0),counted=!!base[i].among&&own.flagged&&!own_&&(said?values.length>1:!ranked)
      // "Together: 17,825.00 (4 rows)" below a list is about all of them, "They have 73 invoices" is not.
      const whole=r.table.rows.length>1&&values.some(v=>integer(v)===r.table.rows.length)&&(base[i]!==nothing||!own_&&!!(context[i].names.size||context[i].time))
      if(base[i]!==nothing&&(own.named&&!tied||counted)||whole){const x=readUnit(r,units[i],nothing,given,letter);if(x.ok)return x}
      for(const other of [...earlier?[earlier[i]]:[],...asked[i]??[],...addressed[i]?[addressed[i]!]:[]]){const x=readUnit(r,units[i],other,given,letter);if(x.ok)return x}
      return own
    }),ok=read.some(x=>x.ok)
    if(!ok){if(!quiet){left++;why.push(stripped(raw).trim().slice(0,160))}}else if(number)confirmed++
    return {ok,scopes:read.map(x=>x.scope),open:read.map((x,i)=>x.compares?(x.wide?undefined:open[i])??context[i]:x.wide||x.named||number||own_?undefined:open[i])}
  }
  const empty=()=>[...base],addressed:(Scope|undefined)[]=readers.map(()=>undefined)
  const lines=text.replace(/\r\n?/gu,'\n').split('\n'),out:string[]=[]
  let heading=empty(),lead=empty(),earlier=empty(),announced=false,i=0,open:(Scope|undefined)[]=[]
  // "- Waiters:" holds for the lines that stand further in, and not for "- Subtotal: 1,440.00" on the same level.
  let nest:{depth:number,lead:Scope[],open:(Scope|undefined)[],announced:boolean}[]=[]
  // The line above a list: without any of its items it says nothing.
  let above:{at:number,lost:boolean,kept:boolean}|undefined
  const below=(kept:boolean,part=true)=>{if(part){if(above){if(kept)above.kept=true;else above.lost=true}}else{if(above?.lost&&!above.kept)out[above.at]='';above=undefined}}
  const sentences=(s:string)=>s.split(/(?<=[.!?…]["'”״)*_]*)(?<!(?<![\p{L}\p{N}])(?:Dr|Mr|Mrs|Ms|Prof|St|Nr|incl|excl|approx|\p{Lu})\.)(?<!(?<![\p{L}\p{N}])No\.(?=\s*\d))\s+(?=[\p{Lu}א-ת"“״(*_\d₪$€])/u)
  while(i<lines.length){
    const line=lines[i]
    if(greeting.test(stripped(line)))readers.forEach((r,k)=>{
      const names=tokens(stripped(line),r.shape,now).filter(x=>x.kind==='name') as (Token&{kind:'name'})[]
      if(!names.length||names.some(n=>n.field.index!==names[0].field.index))return
      addressed[k]={names:new Map([[names[0].field.index,merged(names)]])}
      if(letter&&!base[k].names.size&&!names[0].field.own){base[k]={...base[k],names:addressed[k]!.names};heading[k]=lead[k]=earlier[k]=base[k]}
    })
    if(!line.trim()){out.push(line);if(out.at(-2)?.trim()&&!/[:：][*_]*\s*$/u.test(out.at(-2)!)&&!itemLine.test(out.at(-2)!)){earlier=lead;lead=heading;open=[];nest=[]}i++;continue}
    // Code and formulas stand or fall as one piece.
    const fence=/^\s*(`{3,}|~{3,}|\\\[|\$\$)/u.exec(line)?.[1]
    if(fence){
      const end=fence==='\\['?'\\]':fence;let j=i+1
      if(!line.trim().slice(fence.length).includes(end))while(j<lines.length&&!lines[j].includes(end))j++;else j=i
      const block=lines.slice(i,j+1),inner=block.join(' ').replace(/[`~\\]+/gu,' ')
      const {ok}=test(inner,lead);if(ok)out.push(...block)
      below(ok)
      i=j+1;continue
    }
    if(tableLine(line)||line.includes('|')&&rule(lines[i+1]??'')){
      let j=i;while(j<lines.length&&lines[j].includes('|')&&lines[j].trim())j++
      const block=lines.slice(i,j),split=(l:string)=>l.trim().replace(/^\||\|$/gu,'').split('|').map(c=>stripped(c).trim()),head=split(block[0]),rows=block.slice(1).filter(l=>!rule(l)).map(split)
      const columns=head.map(()=>[] as (Exact|undefined)[])
      // "| row | Item | Total |", as the program lists rows: every cell has to stand in this row.
      const line_=head.findIndex((h,k)=>/^(?:row|line|שורה)$/iu.test(tidy(h))&&rows.some(c=>/^\d+$/u.test(c[k]??''))&&!readers.some(r=>r.table.columns.some(c=>tidy(c.name)===tidy(h))))
      const counted=line_>=0&&rows.every((c,k)=>!/^\d+$/u.test(c[line_]??'')||Number(c[line_])===k+1)
      const copied=(cells:string[])=>readers.some(r=>r.table.rows.filter(x=>counted||x.id===Number(cells[line_])).some(row=>{
        return cells.every((c,k)=>{
          const column=r.table.columns.find(x=>tidy(x.name)===tidy(head[k]??'')),cell=column&&row.cells[column.index]
          if(k===line_||!c)return true
          if(!cell)return false
          const [found]=tokens(c,r.shape,now).filter(t=>t.kind==='number'||t.kind==='time')
          return cell.number?found?.kind==='number'&&readings(found).some(v=>near(v,cell.number,false)):cell.days?found?.kind==='time'&&!!found.span&&found.span.from===cell.days.from&&found.span.to===cell.days.to:sameName(c)===sameName(cell.text)
        })
      }))
      const fine=rows.every(cells=>{
        if(/^\d+$/u.test(cells[line_]??''))return copied(cells)
        // "| 1009 | 2026-03-17 | 1,799.80 |": the row of this document.
        const ids=readers.map(r=>{
          const id=rowName(r.shape)
          for(const [k,c] of cells.entries()){
            if(!id||!/^#?\d{3,}$/u.test(c)||!id.values.includes(c.replace('#','')))continue
            const heading=tidy(head[k]??''),token=/^(?:#|no|nr|number|id|מס|מספר)?\.?$/iu.test(heading)||heading===tidy(id.name)?{kind:'name' as const,field:id,values:[c.replace('#','')],text:c}:numbered(tokens(head[k]+': '+c,r.shape,now),r.shape).find(t=>t.kind==='name'&&t.field.index===id.index)
            if(token)return {k,token}
          }
          return undefined
        }),read=(r:Reckoner,n:number,text:string)=>({text,tokens:[...ids[n]?[ids[n]!.token]:[],...tokens(text,r.shape,now)]})
        const label=cells.filter(c=>!/^[^\p{L}]*\d[\d.,\s]*[^\p{L}]*$/u.test(c)).join(' · '),marked=readers.map((r,k)=>readUnit(r,read(r,k,label),lead[k],given,letter,base[k],announced)),scopes=marked.map(x=>x.scope)
        if(marked.every(x=>x.why==='row'||x.why==='document'))return false
        const sum=/^(?:grand |sub)?(?:totals?|sum|together|overall|all)|^(?:סה|סך|ביחד|הכו?ל)/iu.test(tidy(cells[0]??''))
        // "| Balance due | | 712.15 |": the words of this row say which line below the list it is.
        const ended=readers.map((r,n)=>r.ends.some(e=>e.word.test(label))&&r.closing&&!read(r,n,label).tokens.some(t=>t.kind==='name'&&!t.values.every(v=>r.ends.some(e=>e.titles.includes(v)))))
        return cells.every((c,k)=>{
          const number=tokens(c,readers[0].shape,now).filter(t=>t.kind==='number')
          columns[k]?.push(number.length===1?(number[0] as Token&{kind:'number'}).value:undefined)
          if(!/\d/u.test(c)||ids.some(x=>x?.k===k))return true
          // The day of a document, in the column of the days.
          if(/^(?:date|day|תאריך|יום)$/iu.test(head[k])||readers.some(r=>r.shape.fields.some(f=>f.kind==='date'&&tidy(f.name)===tidy(head[k]))))return readers.some((r,n)=>{
            const id=rowName(r.shape),named=id&&scopes[n].names.get(id.index),day=tokens(c,r.shape,now).find(t=>t.kind==='time')
            return !named||day?.kind!=='time'||!day.span||day.span.from!==day.span.to||r.dated(id,named.values,day.span)
          })
          // The sum below a column of this table can be added up right here.
          const own=columns[k]?.slice(0,-1).filter(x=>x) as Exact[]|undefined
          if(sum&&number.length===1&&own&&own.length>1&&own.length===columns[k].length-1&&compare(own.reduce(add),(number[0] as Token&{kind:'number'}).value)===0)return true
          const text=(k&&head[k]?head[k]+': ':'')+c
          return readers.some((r,n)=>(ended[n]?readUnit(r,read(r,n,label+': '+c),lead[n],given,letter,base[n],announced).ok:readUnit(r,{text,tokens:tokens(text,r.shape,now),cell:true},scopes[n],given,letter,base[n]).ok)||readUnit(r,read(r,n,label+' '+text),lead[n],given,letter,base[n],announced).ok||
            base[n]!==nothing&&!!marked[n].named&&readUnit(r,read(r,n,label+' '+text),nothing,given,letter).ok)
        })
      })
      if(fine)confirmed++
      if(fine)out.push(...block.map(l=>l.replace(/[✅✔☑✓]\ufe0f?(?=\s*\|)/gu,/[א-ת]/u.test(text)?'כן':'yes')))
      else{left++;why.push(block.slice(0,3).join(' ').slice(0,160))}
      below(fine)
      i=j;continue
    }
    if(/^\s*#{1,6}\s/u.test(line)){
      below(true,false)
      const {ok,scopes}=test(line.replace(/^\s*#+\s+/u,''),empty());if(ok)out.push(line)
      heading=ok?scopes:empty();lead=heading;open=[];i++;continue
    }
    const item=itemLine.exec(line),mark=item?.[0]??'',depth=item?.[1].replace(/\t/gu,'    ').length??0
    if(!item)nest=[]
    while(nest.length&&depth<=nest.at(-1)!.depth)({lead,open,announced}=nest.pop()!)
    const listed=announced&&(!!item||/[:：][*_]*\s*$/u.test(lines[i-1]??''))
    if(!item){announced=false;if(!listed)below(true,false)}
    const parts=sentences(line.slice(mark.length)),kept:string[]=[]
    // A line in bold is a title, and what stood below the title before it is over.
    const title=/^\s*\*\*[^*]+\*\*[:：]?\s*$/u.test(line)&&!/\d/u.test(line.replace(/^\s*\*\*\s*\d{1,2}[.)]/u,''))
    let near_=title?heading:lead,gone=false,wide=title?[]:open
    for(const part of parts){
      // "This is a mistake" says nothing without the sentence before it.
      if(gone&&refers.test(part))continue
      const back=refers.test(part),before=back&&near_===lead?earlier:undefined,read=test(part,near_,listed,before,false,lead,back?[]:wide)
      if(read.ok){kept.push(part);near_=read.scopes;wide=read.open;gone=false;continue}
      // "(usually 17%)": a sentence can do without its brackets.
      const shorter=part.replace(/ *\([^()]*\d[^()]*\)/gu,''),rest=shorter!==part&&/\p{L}{3}/u.test(shorter)?test(shorter,near_,listed,before,true,lead,back?[]:wide):undefined
      gone=!rest?.ok
      if(rest?.ok){kept.push(shorter);near_=rest.scopes;wide=rest.open}
    }
    if(kept.length)out.push(mark+kept.join(' '))
    if(listed)below(kept.length>0)
    if(kept.length&&/[:：][*_]*\s*$/u.test(kept.at(-1)!)&&!item)above={at:out.length-1,lost:false,kept:false}
    // The items below a line belong to it, the next line of the same text too.
    if(kept.length&&item&&/[:：][*_]*\s*$/u.test(line))nest.push({depth,lead,open,announced})
    if(kept.length&&(/[:：][*_]*\s*$/u.test(line)||!item)){lead=near_;open=wide;announced=/[:：][*_]*\s*$/u.test(line)}
    i++
  }
  below(true,false)
  // A line that announces a list, and a heading, are nothing without what followed.
  const shown=out.join('\n').replace(ticks,'')
  return {text:left?withoutEmpty(shown):shown.trim(),left,why,confirmed}
}
function withoutEmpty(text:string){
  let lines=text.split('\n')
  for(let again=true;again;){
    again=false
    const next=lines.filter((l,i)=>{
      const announces=/[:：][*_]*\s*$/u.test(l),title=/^\s*#{1,6}\s/u.test(l)||/^\s*\*\*[^*]+\*\*\s*$/u.test(l)
      if(!announces&&!title)return true
      const after=lines.slice(i+1).find(x=>x.trim()),level=/^\s*(#{1,6})\s/u.exec(l)?.[1].length??7,following=after?/^\s*(#{1,6})\s/u.exec(after)?.[1].length:undefined
      const lost=!after||(title?following!==undefined&&following<=level:following!==undefined||/^\s*\*\*[^*]+\*\*\s*$/u.test(after))
      if(lost)again=true
      return !lost
    })
    lines=next
  }
  return lines.join('\n').replace(/\n{3,}/gu,'\n\n').replace(/^(\s*)(\d{1,2})([.)])/gmu,(m)=>m).trim()
}

// Words of a request for a text, an explanation or advice. They say nothing about its subject.
const generic=/^(?:writ\p{L}*|draft|compose|prepare|create|make|give|send|tell|say|explain|describe|summar\p{L}*|overview|letter|e-?mail|mail|message|note|text|report|reply|answer|translat\p{L}*|rewrite|short|shorter|brief\p{L}*|long|longer|friendly|friendlier|formal|polite|nice|simple|clear|sentences?|words?|paragraphs?|lines?|points?|about|boss|manager|accountant|bookkeeper|partner|colleagues?|team|should|would|first|next|then|now|do|does|did|best|better|worst|think|opinion|interesting|important|unusual|surprising|strange|notable|notice|something|anything|learn|insights?|conclusions?|advice|tips?|improve|sav(?:e|ing|ings)|cut|reduce|lower|cost|costs|money|budget|expensive|cheap|cheaper|plan|steps?|why|how|mean|means|meaning|so|high|low|much|many|lot|lots|big|small|normal|ok|okay|sure|thanks?|please|hello|hi|help|english|hebrew|sales|business|year|month|week|תכתו?ב\p{L}*|כתו?ב\p{L}*|לכתוב|תכין|תכיני|הכן|תנסח\p{L}*|נסח\p{L}*|מכתב|מייל|אימייל|הודע[הת]|טקסט|סיכום|תסכם|תסכמי|סכם|הסבר|תסביר\p{L}*|תאר|תתאר|תגיד\p{L}*|תספר\p{L}*|תן|תני|קצר\p{L}*|ארוך|ידידותי\p{L}*|רשמי\p{L}*|מנומס\p{L}*|פשוט\p{L}*|משפט\p{L}*|מילים|לבוס|למנהל\p{L}*|לרואה|חשבון|לצוות|לשותף|כדאי|קודם|ראשון|דעתך|חושב\p{L}*|מעניין|חשוב|חריג|ללמוד|מסקנ\p{L}*|עצה|עצות|טיפ\p{L}*|לשפר|לחסוך|חיסכון|להוזיל|להוריד|עלויות|כסף|תקציב|יקר|זול|תוכנית|צעד\p{L}*|למה|מדוע|איך|אומר\p{L}*|המשמעות|הרבה|מעט|תודה|בבקשה|שלום|באנגלית|בעברית|עסק|שנה|חודש)$/iu
/** A request that sets some rows against others. */
const weighs=/(?<!\p{L})(?:compar\p{L}*|than|versus|vs|other|others|rest|share|percent\p{L}*|proportion|relative|לעומת|מאשר|השוו\p{L}*|תשוו\p{L}*|להשוות|אחרים|אחרות|השאר|יתר|חלק|אחוז\p{L}*)(?!\p{L})|%/iu
/** "Write an invoice for Oak Lane School" starts something new, with figures of its own. */
const starts=re('(?:write|creat(?:e|ing)|make|draft|prepare|issue|generate)(?: (?:me|us|him|her|them))? (?:a|an|another|one)(?: new)? (?:invoice|receipt|offer|quote|quotation|estimate|order|contract|bill|price list|menu)','(?:תכתו?ב|כתו?ב|תכי[ןנ]|הכ[ןי]|תוציא|תנסח|נסח|צור|תצור)(?:י|ו|ני|נו)?(?: (?:לי|לנו|לו|לה|להם))?(?: (?:עוד|גם))? (?:חשבונית|קבלה|הצעת מחיר|הצעה|הזמנה|חוזה|מחירון|תפריט)(?: חדשה?)?(?! (?:על|לגבי|בנוגע))')

/** "Based on this table": then the new text is about it. */
const onTable=re('(?:based on|according to|following|per|from|using|with|out of) (?:this|these|it)(?! (?:week|month|year|morning|customer|client))|(?:this|these|attached|my|our|the) (?:attached )?(?:tables?|lists?|files?|sheets?|spreadsheets?|data|csv|figures|numbers|attachment)','(?:לפי|על סמך|על פי|על בסיס|מתוך|בעזרת) (?:זה|זאת|זו|אלה)|מזה|(?:ה|ש?ב|ל|מה)?(?:טבלה|קובץ|רשימה|נתונים|מספרים)(?: (?:הזאת|הזו|הזה|האלה|המצורפת?|המצורפים))?')

// How Hebrew letters sound in names in Latin letters.
const sound:Record<string,string>={א:'[aeiou]{0,2}',ב:'(?:bb?|v)',ג:'(?:gg?|j)',ד:'dd?',ה:'h?',ו:'(?:[ou]{1,2}|v|w)',ז:'(?:zz?|s)',ח:'[ck]?h',ט:'tt?',י:'(?:[iey]{1,2}|a[iy])',כ:'(?:[ck]h|c?kk?|c|q)',ל:'ll?',מ:'mm?',נ:'nn?',
  ס:'(?:ss?|c)',ע:'[aeiou]{0,2}',פ:'(?:pp?|ph|ff?)',צ:'(?:t?[sz]|c)',ק:'(?:c?k|c|q)',ר:'rr?',ש:'(?:sh|ss?)',ת:'tt?h?'},last:Record<string,string>={ך:'כ',ם:'מ',ן:'נ',ף:'פ',ץ:'צ'}
const sounds=(word:string)=>new RegExp('^'+[...word].map((c,i)=>i&&i===word.length-1&&c==='ה'?'(?:ah?|eh?)':sound[last[c]??c]??c).join('[aeiouy]{0,2}')+'e?$','iu')
/** The request as the table would write it: "דנה" is its "Dana", and "I am Tom" says who writes and not whose rows are meant.
 * Only for texts. A question gets no number for a name that the table does not have. */
function asWritten(text:string,shapes:Shape[],now:Date):string{
  const names=[...new Set(shapes.flatMap(s=>s.fields.filter(f=>f.kind==='text'&&!f.own&&parties.includes(f.role!)).flatMap(f=>f.values)))].filter(v=>/^\p{Script=Latin}/u.test(v)&&v.length<80)
  const found=(word:string)=>{const p=sounds(word),hits=names.filter(v=>p.test(v)||p.test(words(v)[0]??''));return hits.length===1?hits[0]:undefined}
  return (names.length?text.replace(/(?<!\p{L})[א-ת]{3,}(?!\p{L})/gu,w=>{
    for(let n=0;n<=2&&w.length-n>=3&&/^[ולמבשה]*$/u.test(w.slice(0,n));n++){const name=found(w.slice(n));if(name)return (n?w.slice(0,n)+'-':'')+name}
    return w
  }):text).replace(/(?<!\p{L})(?:i['’]?m|i am|my name is|אני|שמי|קוראים לי)\s+([^.!?\n]+)/giu,(all,rest:string)=>shapes.some(s=>tokens(rest,s,now)[0]?.kind==='name')?' ':all)
}

export type Guard={
  /** What the program calculated, for the model. */
  facts:string,
  /** The request with these figures, so short that the model has room for its answer. */
  prompt:(turns:Turn[])=>Turn[],
  check:(text:string,letter?:boolean)=>Checked,
  /** For one more try: what did not fit. */
  critique:(why:string[])=>string,
  /** The text of the table, as something that the person gave. */
  given:string[],
  /** What is missing, and what works. Also that the model read only a part of a long table. Empty when nothing is missing. */
  note:(left:number)=>string,
  /** The calculated figures as an answer, when nothing else is left. */
  instead:()=>string,
  /** The same for a file: only the figures, without a word to the person. Empty when there are none. */
  figures:()=>string,
  /** For the reply beside such a file. */
  replaced:string}
/** A letter that was written with an attached table, or a change of it. The table itself makes it nothing else than a letter. */
export const letterTurn=(messages:Message[])=>ownTextTurn(messages.map(m=>m.attachments?.some(isTable)?{...m,attachments:undefined}:m))
const bytes=(s:string)=>new TextEncoder().encode(s).length
/** About how many tokens a text costs the model, rather too many than too few. Every digit is one, so tables cost much more than prose. */
export const tokensOf=(s:string)=>{
  const n=(p:RegExp)=>s.match(p)?.length??0
  return Math.ceil(1.17*(n(/\p{N}/gu)+.75*n(/[^\p{L}\p{M}\p{N}\s]/gu)+1.05*n(/[a-z]+/giu)+.42*n(/(?![a-z])\p{L}/giu)+.6*n(/\n/gu)))
}
// A Mac with little free memory gives the model 8,192 tokens for the request and the answer.
const promptRoom=6000,address=/^([A-Z]{1,3})(\d+)\*?: /u
const addressRule='Spreadsheet cells have addresses. An asterisk marks a saved formula result, which may be stale or missing.'
/** "A2: 1001	C2: Haifa" as "2: 1001 |  | Haifa". The addresses cost more than the values. */
function withoutAddresses(line:string){
  if(!line.startsWith('│ '))return line
  const cells=line.slice(2).split('\t').map(text=>({text,at:address.exec(text)})),row=cells[0].at?.[2],out:string[]=[]
  if(!row||cells.some(c=>c.at?.[2]!==row))return line
  for(const {text,at} of cells){
    const column=[...at![1]].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1
    while(out.length<column)out.push('')
    out.push(withoutTail(text.slice(at![0].length)))
  }
  return '│ '+row+': '+out.join(' | ')
}
/** The guard for this message, when the conversation has a table and the program did not answer itself. */
export function tableGuard(messages:Message[],locale:Locale,now=new Date()):Guard|undefined{
  const from=tableSource(messages),last=messages.at(-1)
  if(from<0||last?.role!=='user'||last.datasets?.length)return
  const t=(en:string,he:string)=>locale==='he'?he:en,here=from===messages.length-1
  const tables=(messages[from].attachments??[]).filter(isTable).flatMap(readTables)
  if(!tables.length)return
  const shapes=tables.map(shapeOf),spoken=messages.map(m=>m.role==='user'?{...m,content:asWritten(m.content,shapes,now)}:m)
  const read=readMessages(spoken,from,now),before=messages.slice(from,-1).filter(m=>m.role==='assistant'&&m.state!=='error').at(-1)
  // Is this message about the table? The first one is, later ones when they name something of it, change an answer
  // about it or speak of nothing else.
  const change=last.content.length<160&&/(?<!\p{L})(?:(?<!(?:is|was|does|when|if|will|can|because) )it(?! (?:is|was|takes?|will|has|costs?)(?!\p{L}))|this|that|shorter|longer|friendlier|formal|again|translate|rewrite|english|hebrew|אותו|אותה|(?<!(?:כמה|מה|האם) )זה|את זה|קצר|קצרה|ארוך|רשמי|שוב|תרגם|תתרגם|נסח|באנגלית|בעברית)(?!\p{L})/iu.test(last.content)
  // "What is left of the budget?" names lines below the list and limits no rows.
  const rowsOnly=(r:typeof read[number])=>({...r,reading:{...r.reading,parts:r.reading.parts.map(p=>({...p,where:p.where.filter(c=>c.kind!=='is'||!c.values.every(v=>c.field.titles?.includes(v)&&!c.field.values.includes(v)))}))}})
  const limited=(r:typeof read)=>r.some(x=>rowsOnly(x).reading.parts.some(p=>p.where.length))
  // A finished text that only becomes shorter or friendlier needs no new figures.
  const restyle=change&&!!before&&(!!before.writing||letterTurn(messages))&&!limited(read)&&!/(?<!\p{L})(?:add|include|mention|total|sum|how much|how many|הוסף|תוסיפי?|סכום|כמה|סהכ)(?!\p{L})/iu.test(last.content)
  const foreign=Math.min(...read.map(r=>r.reading.left.filter(w=>!generic.test(w)).length)),request=' '+tidy(last.content)+' ',fresh=request.search(starts)>=0&&request.search(onTable)<0
  // "Interest when an invoice is paid late" is no question about these rows.
  const pointed=read.some(r=>r.reading.named||(here||foreign<2)&&r.reading.parts.some(p=>p.where.some(w=>w.kind==='flag'||!!w.field.flag))||tokens(last.content,shapeOf(r.table),now).some(x=>x.kind==='rows'&&(x.the||x.many)||x.kind==='column'))||tidy(last.content).search(tableNouns)>=0
  // What stands in another file of the conversation is no figure of this table, and "what does the script do" is not about the table.
  const others=messages.flatMap(m=>m.role==='user'?(m.attachments??[]).filter(f=>!isTable(f)):[])
  const elsewhere=others.length>0&&!pointed&&/(?<!\p{L})(?:contracts?|agreements?|lease|letters?|documents?|docx?|word|pdf|scripts?|code|programs?|text|images?|pictures?|photos?)(?!\p{L})|חוזה|הסכם|מכתב|מסמך|סקריפט|קוד|תוכנית|תמונה/iu.test(last.content)||!pointed&&/\d\s*(?:כפול|חלקי|ועוד|פחות|times|multiplied by|divided by|plus|minus|[×*+÷])\s*\d/iu.test(last.content)
  const about=!fresh&&((here||foreign<2)&&!elsewhere||pointed||change&&!!before)
  const numbersIn=(s:string)=>tokens(stripped(s),shapeOf(tables[0]),now).flatMap(x=>x.kind==='number'?readings(x):[])
  const own=[...messages.filter(m=>m.role==='user').flatMap(m=>numbersIn(m.content)),...(change&&before?numbersIn(before.content+'\n'+(before.writing?before.writing.title+'\n'+before.writing.body:'')):[])],given=[...own,...[...(messages[from].attachments??[]).filter(isTable),...others].flatMap(f=>printed(f.name)),...others.flatMap(f=>printed(f.text))]
  const relevant=(u:Unit)=>about||!fresh&&u.tokens.some(x=>x.kind==='name'&&words(x.text).join('').length>2||x.kind==='rows'&&x.the)&&u.tokens.some(x=>x.kind==='number')
  // "Make it shorter" and "write to him about it" still speak of the rows that were asked for before.
  let wanted=read
  if(change&&before&&!limited(read))for(let i=messages.length-2;i>=from;i--)if(messages[i].role==='user'){
    const earlier=readMessages(spoken.slice(0,i+1),from,now)
    if(limited(earlier)){wanted=earlier;break}
  }
  // The conditions of the request: "the unpaid invoices of Bezeq and of the Water Corporation", together and one by one.
  const asked=wanted.map(rowsOnly).map(r=>r.reading.parts.flatMap((p):Scope[]=>{
    const names=p.where.flatMap(w=>w.kind==='is'&&!w.not?[{field:w.field,values:w.values}]:[]),flag=p.where.find(w=>w.kind==='flag'),days=p.where.find(w=>w.kind==='days'),paid=payment(shapeOf(r.table))
    const rest={...(flag?.kind==='flag'&&flag.field.index===paid?.index?{paid:flag.yes}:{}),...(days?.kind==='days'?{time:days.spans.length===1?days.spans[0]:{from:Math.min(...days.spans.map(x=>x.from??0)),to:Math.max(...days.spans.map(x=>x.to??99999999)),parts:days.spans}}:{})}
    const late=days?.kind==='days'&&days.field.index===dueDate(shapeOf(r.table))?.index
    // Conditions that a sentence cannot name in one word: an amount, everybody except one, "the three largest".
    const others=p.where.filter(w=>w.kind==='number'||w.kind==='empty'||w.kind==='is'&&w.not||w.kind==='flag'&&w.field.index!==paid?.index),first=p.top?.rows&&p.top.count>1?p.top:undefined,by=p.field?.kind==='number'?p.field:mainAmount(shapeOf(r.table))
    let among:Scope['among']
    if((others.length||first&&by)&&!r.table.gap)try{
      const rows=first&&by?edge(r.table,choose(r.table,p.where).rows,by,!!first.low,first.count).rows:choose(r.table,others).rows
      among={key:JSON.stringify([others,first],plainKeys),ids:new Set(rows.map(x=>x.id))}
    }catch(e){if(!(e instanceof Trouble))throw e}
    const all:Scope={...rest,...(late&&rest.time?{time:{...rest.time,due:true}}:{}),...(among?{among}:{}),names:new Map(names.map(n=>[n.field.index,n]))}
    return [all,...names.flatMap(n=>n.values.length>1?n.values.map(v=>({...all,names:new Map([...all.names,[n.field.index,{field:n.field,values:[v]}]])})):[])]
  }))
  const parts=(r:typeof read[number]):Part[]=>r.table.gap?[]:r.reading.parts.filter(p=>!p.ops.includes('overview'))
  // A request about some of the rows: only they count, unless it compares them with others.
  const some=wanted.map(rowsOnly).map(r=>{
    const own=parts(r)
    try{return !weighs.test(last.content)&&own.length>0&&own.every(p=>p.where.length&&choose(r.table,p.where).rows.length<r.table.rows.length)?own:[]}
    catch(e){if(!(e instanceof Trouble))throw e;return []}
  }),base=some.map((own,i)=>own.length&&own.every(p=>JSON.stringify(p.where,plainKeys)===JSON.stringify(own[0].where,plainKeys))?asked[i][0]:undefined)
  const answer=(table:Table,p:Part)=>{try{return answerPart(table,p,t)}catch(e){if(!(e instanceof Trouble))throw e;return ''}}
  const general=(table:Table,all:boolean):string[]=>{
    if(table.gap)return []
    const s=shapeOf(table),main=mainAmount(s),who=party(s),day=mainDate(s),paid=payment(s),list=[answer(table,{ops:['overview'],where:[]})]
    if(!all)return list
    // "Income" and "Expenses", "Price" and "Shipping": nobody can say which one is the total, so each has its own.
    if(!main){
      for(const field of addable(s).slice(0,4))list.push(...(['sum','max','min','average'] as const).map(op=>answer(table,{ops:[op],field,where:[]})))
      try{list.push(checkText(table,t))}catch(e){if(!(e instanceof Trouble))throw e}
      return list
    }
    const balance=s.fields.filter(f=>f.role==='balance'&&f.kind==='number')
    if(s.mixed===true&&!s.sides)for(const op of ['>','<'] as const)list.push(answer(table,{ops:['sum'],where:[{kind:'number',field:main,op,a:exact(0)}],...(op==='<'?{out:true}:{})}))
    if(balance.length===1&&(s.mixed||s.sides))list.push(answer(table,{ops:['sum'],field:balance[0],last:true,where:[]}))
    if(who)list.push(answer(table,{ops:['sum'],by:who,where:[]}))
    if(who&&paid)list.push(answer(table,{ops:['sum'],by:who,where:[{kind:'flag',field:paid,yes:false}]}))
    if(paid)list.push(answer(table,{ops:['list'],where:[{kind:'flag',field:paid,yes:false}]}))
    if(paid&&states(paid).length)list.push(answer(table,{ops:['sum'],by:paid,where:[]}))
    if(day)list.push(answer(table,{ops:['sum'],by:day,every:'month',where:[]}))
    list.push(answer(table,{ops:['max'],where:[]}),answer(table,{ops:['min'],where:[]}),answer(table,{ops:['average'],where:[]}))
    try{list.push(checkText(table,t))}catch(e){if(!(e instanceof Trouble))throw e}
    return list
  }
  /** More about these rows, when the answer itself does not list them. */
  const around=(table:Table,where:Condition[]):string[]=>{
    if(choose(table,where).rows.length<=10)return []
    const s=shapeOf(table),who=party(s),day=mainDate(s)
    return [...(who&&!where.some(w=>w.field.index===who.index)?[answer(table,{ops:['sum'],by:who,where})]:[]),...(day&&!where.some(w=>w.kind==='days')?[answer(table,{ops:['sum'],by:day,every:'month',where})]:[]),
      ...(['max','min','average'] as const).map(op=>answer(table,{ops:[op],where}))]
  }
  // Small pieces first, when there is no room for everything. What was asked for comes before all others, if need be without its rows.
  const collect=(limit:number,all:boolean,mine=true,measure=bytes)=>{
    const seen:string[]=[];let size=0
    const fits=(x:string)=>{
      const [first,second]=x.split('\n\n'),core=second?.startsWith('|')?first+'\n\n'+second:x
      if(!x||seen.some(s=>s.includes(core))||size+measure(x)>limit)return false
      seen.push(x);size+=measure(x);return true
    }
    return tables.map((table,i)=>{
      const own=parts(wanted[i]).map(p=>answer(table,p)).flatMap(x=>fits(x)?[x]:[x.split('\n\n').filter(b=>!b.startsWith('|')).join('\n\n')].filter(fits))
      const more=!mine?general(table,all):some[i].length?around(table,some[i][0].where):restyle?[]:general(table,all),taken=new Set([...more].sort((a,b)=>measure(a)-measure(b)).filter(fits))
      const list=[...own,...more.filter(x=>taken.has(x))]
      return list.length?(tables.length>1?'**'+place(table,t)+'**\n\n':'')+list.join('\n\n'):''
    }).filter(x=>x).join('\n\n')
  }
  const figures=()=>wanted.map((r,i)=>parts(r).map(p=>answer(tables[i],p)).join('\n\n')).filter(x=>x).join('\n\n')||collect(1500,false)
  const rule='These figures were calculated by the application from the complete attached table. They are exact. For sums, numbers of rows, averages, the largest and the smallest amount use only these figures, exactly as written. Do not add, count, compare or calculate anything yourself, do not show steps of a calculation, do not use tick marks and do not say that something was checked. If a figure is missing here, say in one short sentence that it was not calculated.'+(others.length?' The other attached files are not part of this table. Answer what is asked about them from their own text.':'')
  const whole=about&&tables.some(x=>!x.gap)?collect(5200,true):'',named=[...[...(messages[from].attachments??[]).filter(isTable),...others].flatMap(a=>[a.name,a.text]),...messages.filter(m=>m.role==='user').map(m=>m.content)].join('\n')
  const known=[whole,collect(Infinity,true,false),...(messages[from].attachments??[]).filter(isTable).map(a=>a.text)]
  const facts=!about?'':whole?rule+'\n\n'+whole:tables.some(x=>!x.gap)?'':'The attachment does not hold the whole table. Do not give any sum, number of rows or average.'
  // What the person reads when the model did not get all rows.
  let unread=''
  const prompt=(turns:Turn[]):Turn[]=>{
    const cost=(list:string[])=>list.reduce((n,s)=>n+tokensOf(s),0),over=()=>cost(texts)+tokensOf(figures_)-promptRoom
    let texts=turns.map(x=>x.content),figures_=facts
    if(whole){
      if(over()>0)texts=texts.map((s,i)=>turns[i].role==='user'?s.split('\n').map(withoutAddresses).join('\n').replace(addressRule,'Each line of a sheet is one row and begins with its number.'):s)
      if(over()>0)figures_=rule+'\n\n'+collect(Math.max(900,promptRoom-cost(texts)-tokensOf(rule)),true,true,tokensOf)
      texts=partly(texts,turns,over())
    }
    return turns.map((x,i)=>({...x,content:i===turns.length-1?figures_+'\n\n'+texts[i]:texts[i]}))
  }
  /** Leaves out rows of the tables when the request is too long, the last ones first. Rows with a name or another word of the request stay the longest.
   * A long table is already a part when it comes here. The model and the person are told so. */
  const partly=(texts:string[],turns:Turn[],over:number)=>{
    const files=(messages[from].attachments??[]).filter(isTable),first=files.map(a=>Math.min(...readTables(a).flatMap(x=>x.rows.length?[x.rows[0].id]:[])))
    const plain=new Set(files.flatMap((a,i)=>a.format==='xlsx'||!Number.isFinite(first[i])?[]:a.text.split(/\r\n?|\n/u).slice(first[i]-1).filter(l=>l.trim()))),sheet=Math.min(Infinity,...first.filter((_,i)=>files[i].format==='xlsx'))
    const names=wanted.flatMap(r=>r.reading.parts.flatMap(p=>p.where.flatMap(w=>w.kind==='is'?w.values:[]))),said=wanted.flatMap(r=>r.reading.left).filter(w=>w.length>3&&!generic.test(w)).map(w=>w.toLowerCase())
    const lines=texts.map(s=>s.split('\n')),rows=lines.flatMap((list,i)=>turns[i].role!=='user'?[]:list.flatMap((l,n)=>{
      if(!l.startsWith('│ ')||!plain.has(l.slice(2))&&!(Number(/^│ (?:[A-Z]{1,3})?(\d+)\*?: /u.exec(l)?.[1])>=sheet))return []
      return [{i,n,l,cost:tokensOf(l)+1,rank:names.some(v=>l.includes(v))?2:said.some(w=>l.toLowerCase().includes(w))?1:0}]
    }))
    const all=tables.reduce((n,x)=>n+x.rows.length,0),gone=new Set<string>()
    for(const r of over>0?rows.slice().reverse().sort((a,b)=>a.rank-b.rank):[]){
      if(over<=0)break
      if(!gone.size)over+=30
      gone.add(r.i+':'+r.n);over-=r.cost
    }
    const left=rows.length-gone.size,end=rows.at(-1)
    if(!end||left>=all)return texts
    // A shorter version needs no rows, and for a letter about some rows it is enough that these are there.
    const mine=tables.reduce((n,x,i)=>n+new Set(wanted[i].reading.parts.flatMap(p=>{
      const is=p.where.filter(w=>w.kind==='is'&&!w.not)
      return is.length?choose(x,is).rows.map(r=>r.id):[]
    })).size,0)
    if(!restyle&&(!mine||rows.filter(r=>r.rank===2&&!gone.has(r.i+':'+r.n)).length<mine))unread=t(`The local model could read only ${many(left)} of the ${many(all)} rows. The calculated figures cover all of them.`,`המודל המקומי קרא רק ${many(left)} מתוך ${many(all)} השורות. המספרים שחושבו כוללים את כולן.`)
    lines[end.i][end.n]+=(gone.has(end.i+':'+end.n)?'\u0000':'')+`\n│ (Only ${left} of the ${all} rows are shown here. The calculated figures cover all of them.)`
    return lines.map((list,i)=>list.flatMap((l,n)=>!gone.has(i+':'+n)?[l]:l.includes('\u0000')?[l.split('\u0000\n')[1]]:[]).join('\n'))
  }
  return {
    facts,prompt,
    check:(text,letter=false)=>{
      const run=(given:Exact[])=>checkedText(text,tables,given,letter,relevant,now,asked,about?base:[]),checked=run(given)
      // Only what fits the table was compared with it.
      if(others.length)checked.confirmed=run(own).confirmed
      return about?{...checked,text:withoutForeignMoney(checked.text,named)}:checked
    },
    note:left=>[unread,!left?'':t(`I left out ${left===1?'one part':left+' parts'} of this text, because I could not confirm ${left===1?'it':'them'} with the table. What I can calculate, for example: ${examples(tables[0],t)}`,
      `השמטתי ${left===1?'חלק אחד':left+' חלקים'} מהטקסט, כי לא הצלחתי לאמת ${left===1?'אותו':'אותם'} מול הטבלה. מה שאפשר לחשב, למשל: ${examples(tables[0],t)}`)].filter(x=>x).join(' '),
    critique:why=>'Your last draft had parts that do not fit the table:\n'+why.slice(0,6).map(w=>'- '+w).join('\n')+'\nWrite the complete answer once more. Leave these parts out, or use the calculated figures exactly as written.',
    // The line below a letter reads "866,43" as two numbers, and "12,60.00" of a CSV file as one.
    given:!about?[]:/\d,-?\d/u.test(known.join('\n'))?[...known,...known.map(s=>s.replace(/(?<=\d),(?=-?\d)/gu,' '))]:known,
    instead:()=>{
      const mine=figures()
      return t('The text of the local model did not fit the table, so I do not show it.','הטקסט של המודל המקומי לא התאים לטבלה, ולכן אני לא מציג אותו.')+(mine?' '+t('This is what I calculated:','זה מה שחישבתי:')+'\n\n'+mine:'')
    },
    figures,
    replaced:t('The text of the local model did not fit the table. The file holds the figures that I calculated.','הטקסט של המודל המקומי לא התאים לטבלה. בקובץ נמצאים המספרים שחישבתי.')
  }
}
