// Questions about rows that do not add up and about the rule behind a table.
// Every form is matched from its first word to its last, so a question with a
// filter, a group or another operation keeps its ordinary route. A form that
// also fits other requests is marked weak: it answers only when a rule exists.
export type RuleQuestion={ask:'check'|'explain'|'equal'|'rows'|'more'|'again',columns?:string,file?:string,sheet?:string,weak?:true,
  /** "The Sales table" is a sheet in one workbook and a file among several. */
  table?:string,
  /** Totals or calculations without a table: these may be the ones in the last answer. */
  vague?:true}
const about=/\b(?:rows?|lines?|records?|entries|columns?|fields?|tables?|files?|spreadsheets?|sheets?|worksheets?|workbooks?|csv|excel|data|datasets?)\b|שורות|רשומות|עמודות|טבלה|קובץ|גיליון|גליון|אקסל|נתונים|חוברת/iu
/** Names that a bare reply can refer to, taken from the preceding answer. */
export type RuleContext={files?:string[],sheets?:string[],columns?:string[]}

const marks=/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu
const opening=new RegExp('^(?:(?:hi|hello|hey|ok|okay|so|now|then|also|great|thanks|please|well|היי|שלום|אוקיי|אוקי|עכשיו|אז|תודה|בבקשה|יופי)[,.! ]+|'+
  '(?:can|could|would|will) you (?:please )?|(?:i want|i need|i would like|i\'d like) (?:you )?to |help me (?:to )?|let\'s |'+
  '(?:אפשר|נא|תוכל|תוכלי|תוכלו|אני רוצה|אני צריך|אני צריכה|אשמח) (?=ל|ש|ת|ב))','iu')
function tidy(text:string){
  let q=text.normalize('NFC').replace(marks,'').replace(/[’‘`׳]/gu,"'").replace(/\s+/gu,' ').trim()
    .replace(/\s*[.!?؟…:]+$/u,'').replace(/[, ]+(?:please|thanks|thank you|בבקשה|תודה)$/iu,'').replace(/\s*[.!?؟…:]+$/u,'')
    .replace(/ (?:please|בבקשה)(?= )/giu,'')
  for(let i=0;i<3;i++)q=q.replace(opening,'')
  return q.trim()
}
/** Write a pattern as readable pieces: `{NAME}` stands for a shared group. */
function build(parts:Record<string,string>){
  const expand=(s:string):string=>s.replace(/\{([A-Z]+)\}/gu,(_,key:string)=>'(?:'+expand(parts[key])+')')
  return (...forms:string[])=>forms.map(form=>new RegExp('^(?:'+expand(form)+')$','iu'))
}

const en=build({
  T:"@|(?:(?:this|the|that|my|our|these|your) )?(?:(?:whole|entire|full|attached|selected|uploaded|open|same) )?(?:table|file|spreadsheet|sheet|worksheet|workbook|csv(?: file)?|excel(?: (?:file|sheet))?|data|dataset|data set|numbers|figures)",
  IN:' (?:in|of|from|on|across|within|inside) {T}',
  CHECK:'(?:double[- ]?check|check|verify|audit|scan|inspect|validate|test|review|examine|analy[sz]e|go (?:through|over)|look (?:at|through|over)|search|make sure|confirm)',
  FIND:'(?:find|show|list|get|give|highlight|flag|identify|spot|detect|tell|see|point out|locate|look for|search for|search|check for)(?: (?:me|us|out))?',
  NOT:"(?:do(?:es)?n'?t|do(?:es)? not|did(?:n'?t| not))",
  FAIL:"{NOT}(?: (?:all|always|quite|really|actually|seem to|appear to|correctly|properly))* (?:add up|sum up|tally|total up|compute|balance|reconcile|agree|match(?: up)?|fit|work out|follow (?:the|a|any|that|this|their|the same|its) (?:rules?|formulas?|patterns?|others))(?: (?:correctly|properly|right|together|with (?:the )?(?:others|rest|rule|totals?)|to (?:the|their) totals?))?|(?:are|is) (?:inconsistent|off|wrong|incorrect|mismatched|miscalculated|out of balance)|disagree(?: with (?:the|that|this) rules?)?|break (?:the|that|this|a) (?:rules?|patterns?)|have (?:wrong|incorrect|inconsistent|bad|mismatched) (?:totals|sums|math|maths|arithmetic)",
  ROWS:'(?:(?:any|all|the|some|those|all the|all of the) )?(?:rows?|lines?|records?|entries|totals|sums|numbers|figures|amounts)',
  // Wrong arithmetic is named directly. Other mistakes may mean anything.
  PROBLEM:"{ROWS} (?:(?:that|which|where|who) )?{FAIL}|(?:(?:any|the|all) )?(?:arithmetic(?:al)?|calculation|math|maths|mathematical|sum|summing|addition|adding|totals?) (?:errors?|mistakes?|problems?|issues?|inconsistencies|mismatches)|(?:(?:any|the|all) )?(?:errors?|mistakes?|problems?) (?:in|with) (?:the |any )?(?:totals?|sums?|math|maths|arithmetic|calculations?)|(?:(?:any|the|all) )?(?:wrong|incorrect|inconsistent|mismatched) (?:totals|sums|calculations|rows)|(?:(?:any|the|all) )?rows with (?:wrong|incorrect|inconsistent|mismatched) (?:totals|sums)",
  LOOSE:'(?:(?:any|the|all) )?(?:errors?|mistakes?|problems?|issues|inconsistencies|discrepancies|mismatches)',
  TOTALS:'(?:(?:all|the|all the|these|my|its) )?(?:totals|subtotals|sums|math|maths|arithmetic|calculations|formulas|additions|totals and sums|sums and totals)',
  PLURAL:'everything|it|it all|{T}|{TOTALS}|(?:(?:all|the|all the|these) )?(?:numbers|figures|amounts|rows|columns|lines)',
  ADDS:'(?:(?:all|always|really|correctly) )*(?:adds? up|sums? up|tall(?:y|ies)|balances?)(?: (?:correctly|properly|to (?:the|their) totals?))?',
  RIGHT:'(?:is|are) (?:all )?(?:correct|right|consistent|accurate|calculated (?:correctly|right))',
  RULE:'(?:(?:exact|mathematical|hidden|underlying|main|same|simple) )*(?:rules?|formulas?|relationships?|relations?|connections?|links?|laws?|equations?|dependenc(?:y|ies))',
  COLS:'(?:(?:these|the|those|all|all the|all of the|all these|its|my|different|various) )?(?:(?:number|numeric|numerical) )?(?:columns|fields|numbers|values|figures)',
  JOINS:'(?:(?:that|which) )?(?:(?:is|are) )?(?:there )?(?:connects?|connecting|links?|linking|linked to|ties?|relates?|relating|joins?|governs?|governing|binds?|holds?|exists?|applies|apply|works?)?(?: ?together)?(?: ?(?:between|among|behind|in|of|from|for|to|across))?',
  EACH:'(?: (?:to|with|on) (?:each other|one another))?',
  ONLY:'(?: (?:only|alone|by itself))'
})
const he=build({
  T:'@|ה?(?:טבלה|קובץ|גיליון|גליון|אקסל|נתונים|מסמך|חוברת|מספרים|קובץ ה?אקסל|קובץ ה?-?csv)(?: (?:הזאת|הזו|הזה|האלה|האלו|כולה|כולו|שלי|שלנו|המצורפת|המצורף))?',
  IN:' (?:ב|מ|מתוך |של |בתוך )-?{T}',
  CHECK:'(?:ת?בד(?:ו?ק|קי|קו)|לבדוק|נבדוק|ת?סר(?:ו?ק|קי|קו)|לסרוק|ת?אמת(?:י|ו)?|לאמת|ו?ודא(?:י|ו)?|תוודא(?:י|ו)?|לוודא|(?:ת?עבור|ת?עברי|ת?עברו|לעבור) על|(?:ת?סתכל|ת?סתכלי|הסתכלו) על)(?: לי| לנו)?(?: (?:רק )?את)?(?: כל)?',
  FIND:'(?:ת?מצא(?:י|ו)?|למצוא|ת?חפש(?:י|ו)?|לחפש|הצג(?:י)?|הציג(?:י|ו)|תציג(?:י|ו)?|להציג|הרא(?:ה|י|ו)|תרא(?:ה|י|ו)|להראות|תן|תני|תנו|גל(?:ה|י|ו)|תגל(?:ה|י|ו)|ת?אתר(?:י|ו)?|ת?סמן|ת?סמני|ת?סמנו|זהה|זהי|זהו|תזהה)(?: לי| לנו)?(?: את)?(?: כל)?',
  FAIL:"(?:ש|אשר |ש?הן )?(?:לא|אינן|אינם|אינו|אינה) (?:ממש )?(?:מסתדר(?:ות|ים|ת)?|מסתכמ(?:ות|ים|ת)|מסתכם|מתאימ(?:ות|ים|ה)|מתאים|תואמ(?:ות|ים|ת)|תואם|מתיישב(?:ות|ים|ת)?|עקבי(?:ות|ים|ת)?|נכונ(?:ות|ים|ה)|נכון|מתחבר(?:ות|ים)|מקיימ(?:ות|ים|ת)(?: את)?(?: ה?כלל)?|עומד(?:ות|ים|ת)? בכלל)(?: (?:זו עם זו|אחת עם השנייה|ביניהן|לכלל|נכון|חשבונית|כמו שצריך|לסכום|לסה\"כ))?|(?:ש)?סותר(?:ות|ים) את הכלל",
  ROWS:'(?:כל )?ה?(?:שורות|רשומות|סכומים|סיכומים|מספרים)',
  PROBLEM:'{ROWS} ?{FAIL}|ה?(?:טעויות|שגיאות|בעיות) (?:חישוב|חשבון|חשבוניות|סיכום|סכימה|ב?חישוב(?:ים)?|ב?סכומים|ב?סיכומים)|סכומים (?:שגויים|לא נכונים)|שורות עם סכום (?:שגוי|לא נכון)',
  LOOSE:'ה?(?:טעויות|שגיאות|בעיות|סתירות|אי[- ]התאמות|אי[- ]עקביות|חוסר התאמה)',
  TOTALS:'(?:כל )?ה?(?:סכומים|סיכומים|חישובים|חשבון|נוסחאות|סה"כים)',
  PLURAL:'הכו?ל|{T}|{TOTALS}|(?:כל )?ה?(?:מספרים|שורות|עמודות)',
  ADDS:'(?:מסתדר(?:ים|ות|ת)?|מסתכמ(?:ים|ות|ת)|מסתכם|נכונ(?:ים|ות|ה)|נכון|תקינ(?:ים|ות|ה)|תקין|מתאימ(?:ים|ות|ה)|עקבי(?:ים|ות|ת)?|מחושב(?:ים|ות|ת)? (?:נכון|כמו שצריך))(?: (?:נכון|כמו שצריך|חשבונית))?',
  RULE:'ה?(?:כללים|כלל|חוקים|חוק|חוקיות|נוסחאות|נוסחה|נוסחא|קשרים|קשר|יחסים|יחס|משוואה|משוואות)(?: ה?(?:מדויקת?|מתמטית?|מדויקים|מתמטיים|קבוע))*',
  COLS:'(?:כל )?ה?(?:עמודות|שדות|מספרים|נתונים|ערכים)(?: (?:האלה|האלו|הללו|השונות|המספריות))?',
  JOINS:"(?:ש?(?:מחבר(?:ת|ים|ות)?|מקשר(?:ת|ים|ות)?|קושר(?:ת|ים|ות)?|יש|קיים|קיימ(?:ים|ות|ת)|מתקיימ(?:ים|ות|ת)|מתקיים|חל(?:ים|ה|ות)?|נמצא(?:ים|ות|ת)?))?(?: ?(?:בין|את|על|של|ש?מאחורי|ב))?",
  EACH:'(?: (?:זו לזו|זה לזה|אחת לשנייה|אחת בשנייה|זו בזו|ביניהן|ביניהם|יחד|ביחד))?',
  COL:'(?:ה?עמודה|ה?עמודת|ה?שדה|ה?עמודות) '
})

type Form={ask:RuleQuestion['ask'],list:RegExp[],weak?:true,strong?:true}
/** Forms about a whole table. */
const table:Form[]=[
  {ask:'check',list:[...en('{CHECK} {T}(?: carefully)?,? (?:for|to find|and {FIND}|(?:to|and) see if there are|and see (?:whether|if) it has|to check for|and tell me (?:about|if there are)|to see) {PROBLEM}',
    '(?:are|is) there (?:any )?{PROBLEM}(?:{IN})?','(?:do|can) you (?:see|find|spot) (?:any )?{PROBLEM}(?:{IN})?','(?:do|does) {T} (?:have|contain) (?:any )?{PROBLEM}','{FIND} {PROBLEM}(?:{IN})?',
    '(?:which|what) (?:rows?|lines?|records?|entries|totals|sums)(?:{IN})? {FAIL}(?:{IN})?','(?:does|do|did) {PLURAL}(?:{IN})? {ADDS}(?:{IN})?',
    '(?:is|are) {TOTALS}(?:{IN})? (?:all )?(?:correct|right|consistent|accurate)(?:{IN})?','{CHECK} (?:(?:if|that|whether) )?(?:{PLURAL})(?:{IN})? (?:{ADDS}|{RIGHT})(?:{IN})?',
    '{CHECK} {TOTALS}(?:{IN})?'),
  ...he('{CHECK} {T},? ?(?:ו ?-?{FIND}|כדי ל?{FIND}|עבור|ל|לגבי|לאיתור(?: של)?|: ?(?:האם )?(?:יש )?|(?:ו?האם|אם|ו?תגיד(?:י)? (?:לי )?אם) יש(?: בה| בו| שם)?|ל?חיפוש(?: של)?|יש(?: בה| בו)?)? ?{PROBLEM}',
    '(?:{CHECK} )?(?:(?:האם|אם) )?(?:יש|קיימות|קיימים|ישנן|ישנם)(?:{IN})? {PROBLEM}(?:{IN})?','{FIND}(?:{IN})? {PROBLEM}(?:{IN})?',
    '(?:אילו|איזה|אלו|איזו|מה|מהן|מה הן) ה?(?:שורות|רשומות|סכומים)(?:{IN})? {FAIL}(?:{IN})?',
    '(?:האם |{CHECK} (?:ש|אם |האם )? ?){PLURAL}(?:{IN})? {ADDS}(?:{IN})?','{PLURAL}(?:{IN})? {ADDS}(?:{IN})?','{CHECK} {TOTALS}(?:{IN})?')]},
  {ask:'check',weak:true,list:[...en('{CHECK} (?:{T}|it)(?: carefully)?,? (?:for|to find|and {FIND}|(?:to|and) see if there are) {LOOSE}','(?:are|is) there (?:any )?{LOOSE}(?:{IN})?',
    '(?:does|do) {T} have (?:any )?{LOOSE}','{FIND} {LOOSE}(?:{IN})?',
    '(?:double[- ]?check|check|verify|audit|validate) {T}','(?:is|are) {T} (?:correct|right|consistent)','what is wrong (?:with|in) {T}'),
  ...he('{CHECK} {T},? ?(?:ו ?-?{FIND}|עבור|ל|לגבי|(?:ו?האם|אם) יש(?: בה| בו)?)? ?{LOOSE}','(?:{CHECK} )?(?:(?:האם|אם) )?(?:יש|קיימות)(?:{IN})? {LOOSE}(?:{IN})?','{FIND}(?:{IN})? {LOOSE}(?:{IN})?',
    '(?:ת?בד(?:ו?ק|קי|קו)|לבדוק|נבדוק|ת?אמת(?:י|ו)?|לאמת|ו?ודא|לוודא)(?: לי| לנו)? (?:את )?{T}')]},
  {ask:'explain',list:[...en('(?:what|which) (?:(?:is|are) (?:the )?)?{RULE} ?{JOINS} ?(?:{COLS}|{T})(?:{IN})?','(?:what|which) {RULE} (?:do|does) (?:{COLS}|{T}|the rows)(?:{IN})? (?:follow|obey|use|have)(?:{IN})?',
    '(?:what|which) {RULE} (?:are|is) there(?:{IN})',"how (?:are|do) {COLS}(?:{IN})? (?:related|connected|linked|tied|relate|connect|fit together|depend|work together){EACH}(?:{IN})?",
    '(?:{FIND}|explain|discover|learn|work out|figure out|infer|derive|describe)(?: me)? (?:(?:the|all|any|all the|an?|every|what) )?{RULE} ?{JOINS} ?(?:{COLS}|{T})(?:{IN})?',
    '(?:{FIND}|explain|describe) (?:me )?how {COLS}(?:{IN})? (?:are (?:related|connected|linked|calculated|computed)|relate|connect|fit together){EACH}(?:{IN})?',
    'how (?:are|is) (?:{TOTALS}|{COLS})(?:{IN})? (?:calculated|computed|worked out|derived)(?:{IN})?'),
  ...he('(?:איזה|אילו|איזו|מה|מהו|מהי|מהם|מה הם|מה זה) {RULE} ?{JOINS} ?(?:{COLS}|{T})(?:{IN})?','(?:איך|כיצד) {COLS}(?:{IN})? (?:קשורות|קשורים|מחוברות|מתחברות|תלויות|מתקשרות){EACH}(?:{IN})?',
    '(?:{FIND}|הסבר(?:י|ו)?|תסביר(?:י|ו)?|פענח) {RULE} ?{JOINS} ?(?:{COLS}|{T})(?:{IN})?','(?:איך|כיצד) מחושב(?:ים|ות) (?:{TOTALS}|{COLS})(?:{IN})?')]},
  {ask:'equal',list:[...en('(?:(?:which|what|are there(?: any)?|do (?:any|some)|{FIND}) )?(?:(?:the|any) )?(?:columns|fields)(?:{IN})? (?:(?:that|which) )?(?:are )?(?:always |nearly |almost |mostly )?(?:equal|identical|the same|duplicates?|duplicated|copies|copied)(?: (?:to|of) (?:each other|one another))?(?:{IN})?',
    '(?:(?:which|what|are there(?: any)?|{FIND}) )?(?:(?:the|any) )?(?:duplicate|identical|equal|repeated) columns(?: (?:are there|exist))?(?:{IN})?'),
  ...he('(?:(?:אילו|איזה|אלו|האם יש|יש|{FIND}) )?ה?עמודות(?:{IN})? (?:ש|אשר )?(?:הן )?(?:שוות|זהות|כפולות|חוזרות על עצמן)(?: (?:זו לזו|אחת לשנייה|ביניהן))?(?:{IN})?')]}
]
/** Forms about columns named in the question. The name is group c. */
const named:Form[]=[
  {ask:'explain',weak:true,list:[...en('(?:what|which) {RULE} (?:(?:that|is|are|which) )?(?:connects?|links?|relates?|ties?|(?:holds?|there|exists?)? ?between|gives?|produces?|determines?|defines?|behind|used (?:for|to calculate)|for|calculates?) (?:the )?(?<c>.+?)(?:{IN})?',
    'how (?:is|are|was|were|do you get|does one get) (?:the )?(?<c>.+?)(?: (?:column|field|figure|value))?(?:{IN})? (?:calculated|computed|worked out|derived|determined|obtained|made up|composed|built|related|connected|linked)(?: to (?:each other|one another))?(?:{IN})?',
    "(?:what(?:'s| is| are)|{FIND}) the (?:(?:exact|main) )?(?:rule|formula|equation|calculation|relationship|relation|connection) (?:for|behind|of|between|to get|that gives|used for|that connects) (?:the )?(?<c>.+?)(?: (?:column|field)s?)?(?:{IN})?",
    '(?:which|what) (?:columns|fields) (?:add up to|sum(?: up)? to|make up|give|produce|determine|go into) (?:the )?(?<c>.+?)(?: (?:column|field))?(?:{IN})?','what (?:makes up|adds up to) (?:the )?(?<c>.+?)(?:{IN})?',
    'what (?:is|are) (?:the )?(?<c>.+?) (?:made (?:up )?of|composed of|the sum of|calculated from)','explain (?:how )?(?:the )?(?<c>.+?) (?:column|field)(?:{IN})?'),
  ...he('(?:איך|כיצד|ממה) (?:מחושב(?:ת|ים|ות)?|חושב(?:ה|ו)?|מחשבים|מתקבל(?:ת|ים|ות)?|מורכב(?:ת|ים|ות)?|בנוי(?:ה)?)(?: את)? {COL}?(?<c>.+?)(?:{IN})?',
    '(?:מה|מהי|מהו|{FIND}) ה?(?:נוסחה|נוסחא|כלל|חישוב)(?: ה?מדויקת?)? (?:של |עבור |מאחורי |לחישוב(?: של)? |ש?מחשב(?:ת)?(?: את)? |ל-?){COL}?(?<c>.+?)(?:{IN})?',
    '(?:אילו|איזה|אלו) עמודות (?:מסתכמות ל-?|מרכיבות את |נותנות את |קובעות את |מחברות ל-?){COL}?(?<c>.+?)(?:{IN})?',
    '(?:מה|מהו|איזה|איזו) {RULE}(?: (?:ש?(?:מחבר|מקשר|קושר|יש|קיים|מחברת|מקשרת)))? (?:בין|את) {COL}?(?<c>.+?)(?:{IN})?')]},
  {ask:'check',weak:true,list:[...en('{CHECK} (?:(?:if|that|whether) )?(?:the )?(?<c>.+?)(?: (?:column|field))?(?:{IN})? (?:{ADDS}|is (?:correct|right|consistent|calculated (?:correctly|right)))(?:{IN})?',
    'does (?:the )?(?<c>.+?)(?: (?:column|field))?(?:{IN})? (?:always )?(?:add up|sum up|tally)(?: correctly)?(?:{IN})?','{CHECK} (?:only |just )?(?:the )?(?<c>.+?) (?:columns?|fields?)(?:{ONLY})?(?:{IN})?(?: for (?:{PROBLEM}|{LOOSE}))?',
    '{CHECK} (?:only |just )?(?:the )?(?:columns?|fields?) (?<c>.+?)(?:{ONLY})?(?:{IN})?(?: for (?:{PROBLEM}|{LOOSE}))?','{CHECK} (?:the )?(?<c>.+?)(?:{IN})? for {PROBLEM}(?:{IN})?',
    "(?:which|what|{FIND}) (?:the )?(?:rows?|lines) (?:have|has|with) (?:a |an |the )?(?:wrong|incorrect|inconsistent|mismatched|bad) (?<c>.+?)(?:{IN})?",
    '(?:where|in which rows) (?:do|does) (?:the )?(?<c>.+?)(?: (?:column|field))? not (?:add up|match|agree|tally)(?:{IN})?','(?:where|in which rows) (?:is|are) (?:the )?(?<c>.+?)(?: (?:column|field))? (?:wrong|incorrect|off|inconsistent)(?:{IN})?',
    '(?:(?:which|what|{FIND}) )?(?:the )?rows (?:where|in which) (?:the )?(?<c>.+?)(?: (?:column|field))? (?:{NOT} (?:add up|match|agree|tally)|(?:is|are) (?:wrong|incorrect|off|inconsistent))(?:{IN})?'),
  ...he('{CHECK}(?: רק)?(?: את)? {COL}(?<c>.+?)(?: (?:בלבד|לבד))?(?:{IN})?','(?:האם |{CHECK} (?:ש|אם |האם ) ?){COL}?(?<c>.+?)(?:{IN})? {ADDS}(?:{IN})?',
    '(?:אילו|איזה|ב?אילו) (?:ה)?שורות (?:שבהן |שיש בהן |עם |ש)?{COL}?(?<c>.+?) (?:שגוי|שגויה|לא נכון|לא נכונה|לא מסתדר|לא מסתדרת|לא מסתכם|לא מסתכמת)')]}
]
// A rule the user states names its columns too: Total = Net + VAT.
const stated=[
  /^(?:is|are) (?:the )?(?<a>.+?) (?:(?:always|really|exactly|just) )?(?:equal to|the sum of|the total of|always|really|exactly) (?:the sum of )?(?<b>.+)$/iu,
  /^(?:does|do|is|are|(?:check|verify|confirm|make sure|test|see) (?:that|if|whether)) (?:the )?(?<a>.+?)(?: (?:always|really|exactly))? (?:equals?(?: to)?|=|is(?: (?:always|really))?(?: equal to| the sum of)?|the sum of|match(?:es)?) (?:the sum of )?(?<b>.+)$/iu,
  /^(?:(?:which|what) rows (?:break|violate|do(?:n't| not) (?:follow|satisfy|match))|(?:find|show|show me|list) (?:the )?rows (?:that|which) (?:break|violate|do(?:n't| not) (?:follow|satisfy|match))|check(?: that)?) (?:the rule )?(?<a>.+?) ?= ?(?<b>.+)$/iu,
  /^(?:(?:which|what|find|show|show me|list) (?:the )?rows|where) (?:where |in which )?(?<a>.+?) (?:is not|isn't|do(?:es)?(?:n't| not) equal|!=|<>|≠|differs from) (?:the sum of |equal to )?(?<b>.+)$/iu,
  /^(?:האם |(?:בדוק|בדקי|בדקו|תבדוק|תבדקי|תבדקו|ודא|ודאי|ודאו|וודא) (?:ש|אם |האם ) ?)(?<a>.+?) (?:שווה ל|=|הוא(?: תמיד)?(?: סכום של| הסכום של)?|היא(?: תמיד)?(?: סכום של| הסכום של)?|שווה תמיד ל) ?-?(?<b>.+)$/u,
  /^(?:אילו|איזה|מצא|מצאי|מצאו|הצג|הציגו|הראה) (?:את )?(?:ה)?שורות (?:שבהן |ש)(?<a>.+?) (?:לא שווה ל|שונה מ|אינו|אינה|≠|<>|!=) ?-?(?<b>.+)$/u
]
const operators=/\s*(?:[+*×÷/−–=]|(?<=\s)-|-(?=\s))\s*|\s+(?:plus|minus|times|less|multiplied by|divided by|over|ועוד|פחות|כפול|חלקי)\s+/giu

/** Forms that continue the answer before this question. */
const following:Form[]=[
  {ask:'rows',list:[...en('(?:(?:{FIND}|display|print|open|view|can i see|let me see|i want to see) )?(?:all )?(?:of )?(?:the|those|these|that|this|its) (?:(?:first|other|remaining|disagreeing|mismatched|inconsistent|bad|wrong|failing|odd|same) )*(?:rows?|lines?|exceptions?|records?)(?: (?:(?:that|which) )?{FAIL})?(?: again)?(?:{IN})?',
    '(?:{FIND}|display|print|view)(?: (?:all|only|just))? (?:rows|lines|disagreeing rows|exceptions)(?: (?:that|which))? ?(?:{FAIL})?','(?:{FIND}|display|print|view|open) (?:me )?(?:them|those|these|it|all of them|them all)(?: all)?',
    '(?:which|what) (?:rows?|lines?|ones?)(?: (?:are|is) (?:they|those|these|it|that|this))?','(?:which|what) (?:are|is) (?:they|those|it|(?:those|the|these) rows?)','(?:which|what) (?:rows?|lines?) {FAIL}','where are they'),
  ...he('(?:{FIND} )?(?:את )?(?:כל )?השורות(?: (?:האלה|האלו|הללו|ההן|הבעייתיות|החריגות|{FAIL}))?','{FIND} (?:שורות (?:אלה|אלו|{FAIL})|אותן|אותם|אותה|כולן|את כולן|את אלה|את זה|את זו|את השורה(?: הזאת| הזו)?|השורה(?: הזאת| הזו)?)',
    '(?:אילו|איזה|מה|מהן|איזו|מה הן) ה?שור(?:ות|ה)(?: (?:אלה|אלו|הן|זו|זאת|האלה|{FAIL}))?','(?:מה|איפה) הן')]},
  {ask:'more',list:[...en('(?:(?:{FIND}|are there|is there|do you have|what|which|display) )?(?:(?:any|the|some|all|all the|about the) )?(?:more|other|next|remaining|additional|further|rest of the) rules?(?: (?:are there|do you have|did you find|can you find|exist))?(?:{IN})?','(?:{FIND} )?(?:more|the rest|the others|the next(?: ones?)?|next)','what else(?: did you find)?'),
  ...he('(?:(?:{FIND}|יש|האם יש|אילו|איזה|מה) )?(?:ה?כללים ה?(?:נוספים|אחרים|הבאים)|(?:עוד|שאר|יתר) ה?כללים)(?: (?:יש|מצאת|קיימים))?(?:{IN})?','(?:{FIND} )?(?:עוד|את השאר|השאר|את הבאים|הבאים)','מה עוד(?: מצאת)?')]},
  {ask:'again',list:[...en('(?:(?:{CHECK}|run|do|try|repeat)(?: (?:it|this|that|them|{T}|the (?:check|test|same check)))? )?(?:once )?(?:again|once more)','re-?(?:check|run|verify|test)(?: (?:it|{T}|the check))?','repeat (?:it|the check|that)'),
  ...he('(?:(?:{CHECK}|הרץ|הריצ(?:י|ו)|תריצ?(?:י|ו)?|עש(?:ה|י|ו))(?: (?:זה|אותה|אותו|{T}|ה?בדיקה|את ה?בדיקה))? )?(?:שוב|מחדש|פעם נוספת|עוד פעם)','(?:{CHECK} )?(?:שוב|מחדש) (?:את )?{T}','בדיקה (?:חוזרת|נוספת)')]}
]
const followingNamed:Form[]=[
  {ask:'check',strong:true,list:[...en('(?:{CHECK}|explain|do|try|take|use|show) (?:only|just) (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?','(?:{CHECK}|explain|do|try|take|use) (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?{ONLY}','(?:only|just) (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?','(?<c>.+?) only'),
  ...he('(?:{CHECK} )?(?:רק|אך ורק) (?:את )?{COL}?(?<c>.+?)','{CHECK}(?: את)? {COL}?(?<c>.+?) (?:בלבד|לבד)')]},
  {ask:'check',weak:true,list:[...en('{CHECK} (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?','(?:and )?(?:what|how) about (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?','and (?:the )?(?<c>.+?)(?: (?:columns?|fields?))?'),
  ...he('(?:ו?מה) (?:לגבי|עם|בקשר ל) ?{COL}?(?<c>.+?)','{CHECK}(?: את)? {COL}?(?<c>.+?)')]}
]

const extensions='csv|tsv|xlsx|xlsm|xls|ods'
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')
const stem=(s:string)=>s.replace(/\.[^.]+$/u,'')
const generic=/^(?:this|the|that|my|our|first|second|third|last|each|every|all|other|next|entire|whole|same|excel|active|current|any|which|what|הזה|הזאת|הראשון|השני|האחרון|הנוכחי|שלי|כל|אחר|הבא|excel)$/iu

// Words before "table" that describe it. They are not its name.
const common=/^(?:csv|excel|xlsx?|data|selected|attached|uploaded|open|opened|full|these|those|two|both|new|old|large|big|small|for|and|to|that|which|if|whether|rows?|columns?|there|errors?|mistakes?|problems?|add|up|in|of|on|from|is|are|do|does|not|ש?לא|אם|האם|יש|של|עם|עבור|שורות|זה|זו|זאת|הזו|המצורפת|המצורף|כולה|כולו|שלנו|אקסל|ה?-?csv)$/iu

/** Take a named file or sheet out of a question, as in "in budget.xlsx". */
function locate(question:string,files:string[]){
  let rest=question,file:string|undefined,sheet:string|undefined,table:string|undefined
  const pick=(pattern:RegExp,use:(name:string)=>boolean)=>{
    const found=pattern.exec(rest),name=found?.groups?.n?.replace(/^["'“”]|["'“”]$/gu,'').trim()
    if(!found||!name||!use(name))return
    rest=(rest.slice(0,found.index)+(found.groups?.p?' ':' @ ')+rest.slice(found.index+found[0].length)).replace(/\s+/gu,' ').trim()
  }
  // A mention with "in" is removed. Any other mention becomes "@", the table.
  const before='(?<=^|\\s)(?<p>(?:in|of|from|on|within|inside) |ב-?|מ-?|מתוך |של )?(?:the |את )?',after='(?=$|[\\s,:])'
  const noun='(?:file|table|spreadsheet|workbook)',nounHe='ה?(?:קובץ|טבלה|טבלת)'
  const known=[...files].sort((a,b)=>b.length-a.length).map(escape)
  const names=[...known,`["“][^"“”]+\\.(?:${extensions})["”]`,`[^\\s"“”,:]+\\.(?:${extensions})`].join('|')
  const words=files.map(stem).filter(n=>n.length>1).sort((a,b)=>b.length-a.length).map(escape).join('|')
  const take=(name:string)=>!!(file=name)
  pick(new RegExp(`${before}(?:(?:${noun}|${nounHe}) )?(?:ה-?)?["“]?(?<n>${names})["”]?(?: ${noun})?${after}`,'iu'),take)
  if(!file&&words){
    pick(new RegExp(`${before}(?:${noun}|${nounHe}) ["“]?(?<n>${words})["”]?${after}`,'iu'),take)
    if(!file)pick(new RegExp(`${before}["“]?(?<n>${words})["”]? ${noun}${after}`,'iu'),take)
  }
  const page='(?:sheet|tab|worksheet)',pageHe='ה?(?:גיליון|גליון|לשונית)',word='["“][^"“”]+["”]|[^\\s"“”,:]+'
  const name=(value:string)=>!generic.test(value)&&!/^(?:for|and|to|that|which|where|with|in|of|from|is|are|do|does|has|have|add|not|if|whether|please|ש?לא|אם|האם|יש|של|עם|עבור|שורות) ?/iu.test(value+' ')&&!!(sheet=value)
  pick(new RegExp(`${before}${page} (?:named |called )?(?<n>${word}|[^"“”,:]+?)(?=$|,|:| (?:for|and|to|that|do|does|add)\\b)`,'iu'),name)
  if(!sheet)pick(new RegExp(`(?<=^|\\s)(?:(?<p>(?:in|of|from|on|within) )(?:the )?|(?<=(?:check|verify|audit|scan|inspect|review|open|try|about|test|now|and) )(?:the )?)(?<n>${word}|(?:[^\\s"“”,:]+ ){1,3}?[^\\s"“”,:]+?) ${page}${after}`,'iu'),name)
  if(!sheet)pick(new RegExp(`${before}${pageHe} (?:בשם )?(?<n>${word}|[^"“”,:]+?)(?=$|,|:| (?:ו|ל|אם|האם|יש|לא|שורות))`,'iu'),name)
  const other=(value:string)=>value.split(' ').every(w=>!generic.test(w)&&!common.test(w))&&!!(table=value)
  if(!file&&!sheet){
    pick(new RegExp(`(?<=^|\\s)(?:(?<p>(?:in|of|from|on|within) )(?:the )?|(?<=(?:check|verify|audit|does|do|is) )(?:the )?)(?<n>["“][^"“”]+["”]|(?:[^\\s"“”,:]+ ){0,2}?[^\\s"“”,:]+?) (?:table|spreadsheet|workbook|file)${after}`,'iu'),other)
    if(!table)pick(new RegExp(`${before}(?:(?:ה?קובץ|ה?טבלה) (?:בשם )?(?=["“])|(?:ה?קובץ|ה?טבלה) בשם |טבלת )(?<n>["“][^"“”]+["”]|[^\\s"“”,:]+?)(?=$|,|:| (?:ו|ל|אם|האם|יש|לא|שורות))`,'iu'),other)
  }
  return {rest:rest.replace(/^[,: ]+|[,: ]+$/gu,''),...(file?{file}:{}),...(sheet?{sheet}:{}),...(table?{table}:{})}
}

// Conditions, periods and other calculations are not names of columns.
const condition=/(?:^|\s)(?:where|when|whose|since|before|after|per|grouped|over|under|above|below|greater|more than|less than|at least|at most|rows?|records?|average|mean|median|highest|lowest|top|bottom|duplicates?|missing|null|empty|blank|outliers?|trend|forecast|correlation|percentage of|share of|by|vs|versus|in (?:19|20)\d\d|for (?:19|20)\d\d|(?:between|from) \d|כאשר|שבהן|שבהם|לפי|מעל|מתחת|אחרי|לפני|שורות|רשומות|ממוצע|חציון|הגבוה|הנמוך|כפילויות|חסרים|חסרות|ריקים|ריקות|חריגים|חריגות|מגמה|תחזית)(?=$|\s)|[<>]|(?:^|\s)(?:19|20)\d\d$/iu
const pronoun=/^(?:it|this|that|them|these|those|one|more|again|everything|all|anything|something|there|rules?|the rules?|columns?|the columns?|fields?|table|the table|this table|file|data|me|you|please|yes|no|(?:the )?(?:calculations?|math|answer|result)|ה?חישוב(?:ים)?|התשובה|התוצאה|זה|זאת|זו|הכול|הכל|אותו|אותה|אותם|אותן|עוד|שוב|כן|לא|הכללים|העמודות|הטבלה|הקובץ|הנתונים|אותי)$/iu
function columnPhrase(raw:string|undefined){
  const text=raw?.trim()
  if(!text||text.length>300)return
  const bare=text.replace(/["“”][^"“”]*["“”]/gu,'x')
  // More words than this describe something. They do not name a column.
  if(condition.test(bare)||pronoun.test(text)||bare.split(/\s+/u).length>14||/[?!;]/u.test(bare)||!/[\p{L}\p{N}]/u.test(text))return
  return text
}
const match=(forms:Form[],q:string)=>{
  for(const form of forms)for(const pattern of form.list){
    const found=pattern.exec(q)
    if(found)return {form,name:found.groups?.c}
  }
}

/** What a question asks about the rules of a table, or nothing. */
export function ruleQuestion(question:string,files:string[]=[],context?:RuleContext):RuleQuestion|undefined{
  if(question.length>600)return
  const q=tidy(question)
  if(!q)return
  if(context){
    // A bare name answers "which one?".
    const is=(list:string[]|undefined,loose:boolean)=>list?.find(n=>[n,...(loose?[stem(n)]:[])].some(v=>v.toLowerCase()===q.replace(/^["“'](.*)["”']$/u,'$1').toLowerCase()))
    const file=is(context.files,true),sheet=is(context.sheets,false),column=is(context.columns,false)
    if(file)return {ask:'again',file}
    if(sheet)return {ask:'again',sheet}
    if(column)return {ask:'check',columns:'"'+column+'"'}
  }
  const {rest,...place}=locate(q,[...files,...(context?.files??[])])
  const placed=!!place.file||!!place.sheet||!!place.table
  if(context){
    const found=match(following,rest)
    if(found&&!(placed&&found.form.ask!=='rows'))return {ask:found.form.ask,...place}
    if(placed&&/^(?:(?:(?:and|now|check|verify|try|open|use|do|what about|how about|and what about|the same (?:for|in|on)|do the same (?:for|in|on)) )?@?|(?:(?:ו?מה (?:לגבי|עם)|ת?בדו?ק(?:י|ו)?(?: את)?|פתח(?: את)?) )?@?)$/iu.test(rest))return {ask:'again',...place}
  }
  const whole=match(table,rest)
  if(whole)return {ask:whole.form.ask,...place,...(whole.form.weak?{weak:true as const}:{}),
    ...(whole.form.ask==='check'&&!placed&&!about.test(rest)?{vague:true as const}:{})}
  for(const pattern of stated){
    const {a,b}=pattern.exec(rest)?.groups??{}
    if(!a||!b||!operators.test(b)&&!/\s(?:and|ו)/u.test(b)){operators.lastIndex=0;continue}
    operators.lastIndex=0
    // Numbers in the rule are not columns. Powers and labels belong to algebra.
    const operands=[a,...b.replace(/^(?:the sum of|הסכום של|סכום של) /iu,'').split(operators)].filter(n=>n&&!/^[\d.,%]+$/u.test(n.trim()))
    const columns=/[\^:]|\bidentity\b/iu.test(rest)?undefined:columnPhrase(operands.join(', '))
    if(columns)return {ask:'check',columns,...place,weak:true}
  }
  const one=match(named,rest)
  if(one){
    const columns=columnPhrase(one.name)
    if(columns)return {ask:one.form.ask,columns,...place,weak:true}
  }
  if(!context)return
  const next=match(followingNamed,rest),columns=columnPhrase(next?.name)
  return next&&columns?{ask:next.form.ask,columns,...place,...(next.form.strong?{}:{weak:true as const})}:undefined
}
