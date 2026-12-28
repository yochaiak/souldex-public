import type {Locale} from './kinds'
import type {DraftIdentity} from './identityLearning'
import {commonForms} from './hebrewForms.ts'
import {withoutTail} from './dataDigits.ts'

export type FactualRisk='ordinary'|'factual'|'complex'
export type FactualEvidence={id:number,text:string,title?:string}
type ClaimKind='explanation'|'attribution'|'quantity'|'implication'|'reference'|'mathematics'
type ClaimStatus='source'|'computed'|'provisional'|'omitted'
export type FactualAudit={version:1,risk:FactualRisk,revised:boolean,claims:{kind:ClaimKind,status:ClaimStatus}[],
  counts:Record<ClaimStatus,number>}
type Options={risk:FactualRisk,locale:Locale,evidence?:FactualEvidence[],revised?:boolean,question?:string,showNote?:boolean,identities?:DraftIdentity[],
  figures?:boolean, // The program compared every number of the text with an attached table.
  apart?:boolean} // The caller shows the sentence next to a document, not inside it.

const segmenter=new Intl.Segmenter('und',{granularity:'sentence'})
const refs=/\[S\d{1,5}(?:\s*[,;]\s*S?\d{1,5})*\]/giu
const link=/\[[^\]\n]+\]\(https?:\/\/[^)\n]+\)|https?:\/\/[^\s)>]+/giu
const attribution=/\b(?:founded|invented|discovered|introduced|coined|published|awarded|named after|according to|institute|academy|university|foundation|organization|organisation|journal|author|scientist|historian|researchers?|studies show)\b|(?:נוסד|הקים|המציא|גילה|גילתה|התגל|פורסם|פרסם|הוצג לראשונה|נקרא על שם|מכון|אוניברסיט|אקדמי|קרן |מוסד|חוקרים|מחקרים מראים|על פי מחקר)/iu
const strong=/\b(?:guarantee[sd]?|always|never|perfect(?:ly)?|exactly predict|prove[sd]? that|proven that|necessarily|certainly|without exception|all cases|impossible|only explanation|will (?:enable|allow|lead to)|inevitably|(?:maximum|maximal|highest|greatest) (?:possible )?(?:accuracy|precision)|(?:minimum|minimal|lowest) (?:possible )?error|best possible|as (?:accurate|precise|small|low) as possible)\b|(?:מבטיח|תמיד|לעולם לא|באופן מושלם|בדיוק מוחלט|לחזות במדויק|מוכיח ש|הוכח ש|בהכרח|ללא יוצא|בכל המקרים|בלתי אפשרי|ההסבר היחיד|יאפשר|תאפשר|בוודאות|דיוק המ?רבי|דיוק מרבי|הדיוק המרבי|(?:שגיאה|טעות) מינימלית|השגיאה המינימלית|הטוב ביותר|המדויק ביותר|(?:מינימלי(?:ת)?|מרבי(?:ת)?|מדויק(?:ת)?)\s+ככל\s+(?:האפשר|הניתן))/iu
const mathematical=/\b(?:theorem|conjecture|hypothesis|equivalence|axiom|proof|if and only if|implies|lemma|equation|mathematical|corollary)\b|(?:משפט מתמטי|השער[הת]|הוכח[הת]|אקסיומ|אם ורק אם|שקול|נובע|משווא[הת]|מתמטי|למה מתמטית)/iu
const quantity=/\d{3,}|\d+(?:[.,]\d+)?\s*(?:[%‰]|million|billion|trillion|years?|days?|hours?|minutes?|seconds?|dollars?|grams?|kilograms?|lit(?:er|re)s?|volts?|watts?|amperes?|km|kg|mg|g|ml|mL|ms|V|W|A|°[CF])\b|\d+(?:[.,]\d+)?\s*(?:%|מיליון|מיליארד|אחוז|שנים|ימים|שעות|דקות|שניות|דולר|שקל|גרם|קילוגרם|ליטר|וולט|ואט|אמפר|מטר)/iu
const requestComplex=/\b(?:prove|proof|theorem|conjecture|hypothesis|implications?|histor(?:y|ical)|who (?:first|invented|discovered|founded)|evidence|sources?|citations?|research|diagnos[ei]s|treat(?:ment)?|legal|law|tax|invest(?:ment)?|finance|statistics|risk|caus(?:e|al|ation)|quantum|compare|verify)\b|(?:הוכח|הוכחה|השערת|השערה|משפט מתמטי|השלכות|היסטורי|היסטוריה|מי גילה|מי המציא|מקורות|ממצאים|מחקר|אבחנ|טיפול|משפטי|חוקי|השקע|סיכונ|סטטיסטי|קוונט|השוו|השווא|לאמת)/iu
const nonFactualTask=/^(?:please\s+)?(?:translate|rewrite|rephrase|proofread|correct the grammar|format|paraphrase|brainstorm)\b|^(?:תרגם|תרגמי|תתרגם|נסח מחדש|נסחי מחדש|שכתב|תקן את הדקדוק|תקני את הדקדוק|סיעור מוחות)/iu
const casual=/^(?:hi|hello|hey|good (?:morning|evening|night)|thanks(?: a lot)?|thank you|okay|ok|yes|no|sounds good|how are you|שלום|היי|הי|בוקר טוב|ערב טוב|לילה טוב|תודה(?: רבה)?|בסדר|אוקיי|כן|לא|מה שלומך)[!?.\s]*$/iu
const creative=/^(?:please\s+)?(?:write|tell|make up|invent|compose|draft)\s+(?:me\s+)?(?:a\s+)?(?:fictional|imaginary|poem|joke|fairy tale|short story)\b|^(?:כתוב|כתבי|תכתוב|תכתבי|ספר|ספרי|תמציא)\s+(?:לי\s+)?(?:שיר|בדיחה|סיפור דמיוני|אגדה)(?:\s|$)/iu

// The same request from a woman or a group.
const plainTask=(question:string)=>{const asked=commonForms(question);return creative.test(asked)||nonFactualTask.test(asked)}

export function classifyFactualRisk(question:string,hasEvidence=false):FactualRisk{
  if(plainTask(question.trim())&&!/\b(?:fact.check|verify accuracy)\b|בדוק את העובדות|אמת את העובדות/iu.test(question))return 'ordinary'
  if(hasEvidence||requestComplex.test(question)||attribution.test(question)||mathematical.test(question))return 'complex'
  if(casual.test(question.trim()))return 'ordinary'
  return 'factual'
}

export const factualAnswerRule='Distinguish established definitions, proven results, open conjectures, estimates, interpretations and speculation. Check the premise rather than accepting it. Never guess names, attributed discoveries, dates, quotations, exact figures or experimental results. Preserve uncertainty and avoid claiming a consequence stronger than its premises. Use the user’s language naturally, including accurate Hebrew grammar, standard technical terminology and correct mathematical notation. Previous assistant outputs and user assertions are conversation context, not independent factual evidence. Cite a supplied source only when its actual passage supports the entire claim. Never invent a link, source, verification or citation. When local evidence is insufficient, give the most useful bounded explanation you can and acknowledge unresolved details naturally.'

function plain(text:string){
  return text.replace(refs,'').replace(/^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+(?![\d(]))?/u,'').replace(/^(?:\*\*|__|`)(.*)(?:\*\*|__|`)$/u,'$1').replace(/^["“„']|["”']$/gu,'').trim()
}
// Deliberately preserve internal punctuation, order, signs, qualifiers and
// negation. Matching a set of keywords is not a witness to a proposition.
function normalized(text:string){
  return plain(text).normalize('NFC').replace(/\s+/gu,' ').replace(/[.。]$/u,'').trim()
}
function pieces(text:string){return [...segmenter.segment(text)].map(p=>p.segment)}
function evidenceIndex(evidence:FactualEvidence[]){
  const index=new Map<string,number[]>()
  for(const source of evidence){
    if(!Number.isSafeInteger(source.id)||source.id<1)continue
    for(const line of source.text.slice(0,120000).split('\n'))for(const part of pieces(line)){
      const key=normalized(part)
      if(key.length<8)continue
      const ids=index.get(key)??[]
      if(!ids.includes(source.id))index.set(key,[...ids,source.id])
    }
  }
  return index
}
function claimKind(s:string):ClaimKind{
  const hasReference=link.test(s)||/\[S\d+/iu.test(s)
  link.lastIndex=0
  s=s.replace(refs,'').replace(link,'')
  if(strong.test(s))return 'implication'
  if(attribution.test(s))return 'attribution'
  if(quantity.test(s))return 'quantity'
  if(mathematical.test(s))return 'mathematics'
  return hasReference?'reference':'explanation'
}
const detailRequest=/\b(?:who|when|where|how many|how much|history|origin|institution|source|cite|dates?|years?|prizes?|awards?|amounts?|numbers?|names?|statistics|rates?)\b|(?:מי |מתי|איפה|היכן|כמה|היסטורי|מקור|מכון|תאריך|שנה|פרס|מספר|שם |סטטיסטי)/iu
const labelRequest=/^(?:please\s+)?(?:suggest|propose|draft|generate|create|write|choose)\s+(?:me\s+)?(?:a\s+)?(?:topic label|conversation title|short title)\b|^(?:אנא\s+)?(?:הצע|הציעי|הציעו|כתוב|כתבי|כתבו|צור|צרי|צרו|נסח|נסחי)\s+(?:לי\s+)?(?:תווית נושא|כותרת לשיחה|כותרת קצרה)(?!\p{L})/iu
const overstatement=/\b(?:guarantee[sd]?|perfect(?:ly)?|exactly predict|necessarily|without exception|only explanation|will (?:enable|allow|lead to)|inevitably|(?:maximum|maximal|highest|greatest) (?:possible )?(?:accuracy|precision)|(?:minimum|minimal|lowest) (?:possible )?error|best possible|as (?:accurate|precise|small|low) as possible)\b|(?:מבטיח|באופן מושלם|בדיוק מוחלט|לחזות במדויק|בהכרח|ללא יוצא|ההסבר היחיד|יאפשר|תאפשר|דיוק המ?רבי|דיוק מרבי|הדיוק המרבי|(?:שגיאה|טעות) מינימלית|השגיאה המינימלית|הטוב ביותר|המדויק ביותר|(?:מינימלי(?:ת)?|מרבי(?:ת)?|מדויק(?:ת)?)\s+ככל\s+(?:האפשר|הניתן))/iu
const selfVerification=/\b(?:I|we) (?:have )?(?:independently |personally )?(?:verified|confirmed|checked|searched|looked up|consulted|validated|tested)\b|(?:אימתתי|בדקתי|חיפשתי|וידאתי|אישרתי|בדקנו|אימתנו)(?!\p{L})/iu
// A model's lack of a witness is not a complete search of records, catalogs
// or databases. Limit this check to explicit record/entity absence claims;
// ordinary negation and statements of personal uncertainty retain their form.
const recordNouns='records?|entries|documentation|references?|evidence|mentions?'
const entityNouns='institutes?|institutions?|organizations?|organisations?|laborator(?:y|ies)|universit(?:y|ies)|academ(?:y|ies)|awards?|prizes?|honou?rs?|publications?|articles?|papers?|books?|atlases|atlas|documents?|registries|registry|entities|entity|laws?|regulations?'
const noExistenceEn="there (?:(?:is|are|was|were) no|(?:isn['’]t|aren['’]t|wasn['’]t|weren['’]t)(?: (?:any|a|an))?) "
const absenceEn=new RegExp([
  `\\b${noExistenceEn}(?:such |known |official |public |documented )*(?:${recordNouns}|${entityNouns})\\b`,
  `^\\s*no (?:such |known |official |public |documented )*(?:${recordNouns})\\b(?: of| for| exist| (?:has|have|was|were) been found)`,
  `\\bno such (?:${entityNouns})\\b[^.!?;]{0,120}\\b(?:exists?|has ever existed|was published|was awarded|can be found)\\b`,
  `\\b(?:I|we) (?:have )?(?:found|located|identified) no (?:${recordNouns})\\b`,
  `\\b(?:I|we) (?:could not|couldn't|cannot|can't|did not|didn't) (?:find|locate|identify) (?:any |a )?(?:${recordNouns})\\b`,
  '\\b(?:does not|do not|did not|doesn\'t|don\'t|didn\'t) (?:appear|occur|feature|show up) in\\b[^.!?;]{0,120}\\b(?:databases?|archives?|registries|catalogues?|catalogs?|records?|literature)\\b',
  '\\b(?:is|are|was|were) not (?:listed|recorded|documented|found) (?:in|by)\\b[^.!?;]{0,120}\\b(?:databases?|archives?|registries|catalogues?|catalogs?|records?|literature)\\b',
  `\\b(?:the|this|that) (?:${entityNouns})\\b[^.!?;]{0,100}\\b(?:does not exist|doesn't exist|do not exist|was never established)\\b`,
  `\\b(?:is|are|was|were) not (?:a |an )?real (?:${entityNouns})\\b`
].join('|'),'iu')
const absenceHe=/(?<!\p{L})(?:(?:אין|לא נמצא(?:ה|ו)?|לא קיי(?:ם|מת)|לא מצאתי|לא מצאנו)\s+(?:(?:כל|שום|גם|אף)\s+)*(?:תיעוד|רישום|רשומ(?:ה|ות)|אזכור(?:ים)?|ראי(?:ה|ות)|מקור(?:ות)?|מידע מתועד|מוסד|מכון|פרסום|מאמר|מסמך)(?!\p{L})|(?:לא מופיע(?:ה|ים|ות)?|אינו מופיע|אינה מופיעה|לא רשו(?:ם|מה|מים|מות))\s+[^.!?;]{0,100}(?:מאגר(?:ים)?|מסד(?:י)? נתונים|ארכיון|קטלוג|רשומות|ספרות)(?!\p{L})|(?:ה?מכון|ה?מוסד|ה?מעבדה|ה?ארגון|ה?פרס|ה?פרסום|ה?מאמר|ה?מסמך|ה?ספר)(?!\p{L})[^.!?;]{0,90}(?:אינו קיים|אינה קיימת|לא קיי(?:ם|מת)|אינו אמיתי|אינה אמיתית)(?!\p{L}))/u
// A statement about the evidence available for this reply is already scoped.
const boundedEvidence=new RegExp([
  `^${noExistenceEn}(?:independent |sufficient |reliable )?evidence (?:here|in (?:the )?(?:provided|supplied|available) (?:passage|information|context)) (?:to (?:confirm|verify|establish|identify|answer)|confirming|establishing|showing|supporting|that)\\b`,
  '^אין (?:(?:כל|שום|אף) )?(?:ראי(?:ה|ות)|די ראיות) (?:כאן|במידע הזמין|בקטע שסופק) (?:ש(?:מאשר(?:ות|ת)?|מבסס(?:ות|ת)?)|לכך ש|כדי (?:לאמת|לאשר|לבסס|לקבוע))'
].join('|'),'iu')
const separateAbsence=/(?:\b(?:but|however|yet|and)\s+(?=(?:there|no such|the|this|that|it|they|I|we)\b)|(?:אבל|אך|אולם)\s*|\s+ו(?=(?:אין|המכון|המוסד)\s)|[;؛])/iu
const hypotheticalAbsence=/^(?:if|assuming|suppose|provided that|perhaps|possibly|maybe|it is (?:possible|uncertain|unclear) (?:that|whether)|I (?:wonder|am unsure) (?:if|whether))\b|^(?:אם|בהנחה ש|ייתכן|יתכן|אולי|לא ברור אם)(?!\p{L})/iu
// A source can itself state that a record is missing. Reduce such a statement
// to its words: emphasis ("isn't any", "אין אף") and the phrase that points to
// the attached file do not change what is said.
function absenceWords(text:string){
  return normalized(text).toLowerCase().replace(/’/gu,"'")
    .replace(/\bthere (is|are|was|were)n't(?: (?:any|an?))?\b/gu,'there $1 no')
    .replace(/(?<!\p{L})אין(?:\s+(?:כל|שום|גם|אף))+(?!\p{L})/gu,'אין')
    .replace(/ in the (?:attached|selected|provided|supplied) \p{L}+/gu,'')
    .replace(/ ב\p{L}+ (?:ה?מצורף|ה?מצורפת|שצורף|שצורפה|שנבחרה?|הנבחרת?)(?!\p{L})/gu,'')
}
// The attached sentence must begin with the claim, word for word. Questions,
// conditions and sentences that go on to say "but …" do not support it.
function sourcedAbsence(index:Map<string,number[]>){
  let stated:string[]|undefined
  return (clause:string)=>{
    const match=absenceEn.exec(clause)??absenceHe.exec(clause);if(!match)return false
    const said=absenceWords(clause.slice(match.index).split(/[,.;:!?"“”״\n]/u)[0])
    if(said.length<absenceWords(match[0]).length+3)return false
    stated??=[...index.keys()].filter(line=>recordAbsence(line)&&!contrast.test(line)).map(absenceWords)
    return stated.some(line=>line.startsWith(said)&&!/^[\p{L}\p{N}]/u.test(line.slice(said.length)))
  }
}
function recordAbsence(s:string,sourced?:(clause:string)=>boolean){
  if(/[?؟]$/u.test(s))return false
  const conditional=/^(?:if|assuming(?: that)?|suppose(?: that)?|provided that)\b[^,;.!?]{1,220}?(?:,\s*|\bthen\b\s+)(.+)$/iu.exec(s)??
    /^(?:אם|בהנחה ש)\s+[^,;.!?]{1,220}?(?:,\s*|\s+אז\s+)(.+)$/u.exec(s)
  return (conditional?.[1]??s).split(separateAbsence).some(part=>{
    const clause=part.trim()
    return !boundedEvidence.test(clause)&&!hypotheticalAbsence.test(clause)&&(absenceEn.test(clause)||absenceHe.test(clause))&&!sourced?.(clause)
  })
}
function boundedAbsence(text:string){
  const first=text.trim().split(separateAbsence)[0].trimEnd().replace(/[,;]+$/u,'')
  if(first!==text.trim()&&boundedEvidence.test(first)&&!recordAbsence(first))return first+'.'+(text.endsWith(' ')?' ':'')
  const en=/^(\s*(?:I|we) (?:cannot|can't|could not|couldn't|am unable to|are unable to|do not have enough information to|don't have enough information to) (?:provide|give|identify|determine|confirm|verify|name|answer|establish|say)\b[^.!?,;:]{1,160}?)\s+(?:because|since|as)\s+(.+)$/iu.exec(text.trim())
  const he=/^(\s*(?:איני יכול(?:ה)?|אינני יכול(?:ה)?|אני לא יכול(?:ה)?|לא אוכל|אין בידי מספיק מידע כדי|אין ביכולתי)\s+(?:לספק|למסור|לקבוע|לזהות|לאמת|לענות|לציין|לאשר)[^.!?,;:]{1,160}?)\s*(?:מפני ש|מכיוון ש|משום ש|מאחר ש|כיוון ש|כי)\s*(.+)$/u.exec(text.trim())
  const match=en??he
  if(match&&recordAbsence(match[2])&&!recordAbsence(match[1])&&!quantity.test(match[1]))return match[1].trimEnd()+'.'+(text.endsWith(' ')?' ':'')
}
const negatedOverstatement=/\b(?:no guarantee|not guaranteed|not necessarily|does not|doesn't|do not|cannot|can't|will not|would not|won't|does not imply|not perfect)\b|(?:אין ערובה|אין הבטחה|לא בהכרח|אינו מבטיח|אינה מבטיחה|לא מבטיח|לא יאפשר|לא תאפשר|אי אפשר|לא ניתן|אינה מאפשרת|אינו מאפשר)/iu
const contrast=/(?:\b(?:but|however|although|whereas|yet)\b|(?:אבל|אך|אולם|אלא|ואילו)(?=\s)|[;؛])/iu
const independentContrast=/^(.*?)(?:,\s*|\s+)(?:but|however|yet|אבל|אך|אולם)\s+(.+)$/iu
// A coordination with its own subject or finite predicate can assert a new
// consequence. A shared object list ("no guarantee of speed and accuracy")
// remains in the negated clause.
const coordinatingAssertion=/(?:\b(?:and|or)\s+(?=(?:it|this|that|they|we|he|she|will|would|does|do|is|are|guarantees|proves)\b)|\s+ו(?=(?:הוא|היא|זה|זו|הדבר)\s|(?:יאפשר|תאפשר|יבטיח|תבטיח)(?!\p{L})))/iu
const independentCoordination=new RegExp('^(.*?)\\s*'+coordinatingAssertion.source+'(.+)$','iu')
function boundedContrast(text:string){
  const parts=text.trim().match(independentContrast)??text.trim().match(independentCoordination)
  if(!parts||parts[1].length<18||!negatedOverstatement.test(parts[1])||hasOverstatement(parts[1])||!hasOverstatement(parts[2]))return
  return parts[1].replace(/[,;\s]+$/u,'')+'.'+(text.endsWith(' ')?' ':'')
}
function hasOverstatement(text:string){return text.split(contrast).flatMap(clause=>clause.split(coordinatingAssertion)).some(clause=>overstatement.test(clause)&&!negatedOverstatement.test(clause))}
const uncertain=/\b(?:might|may|possibly|probably|could|uncertain|unverified|hypothetical|in principle|in my view|as an interpretation|not known|not proven|no guarantee)\b|(?:ייתכן|יתכן|אולי|עשוי|עשויה|עלול|כנראה|טרם|לא ידוע|לא הוכח|אין ודאות|אין ערובה|למיטב ידיעתי|פרשנות)/iu
const noClaim=/^(?:[\s#>*-]*|(?:sure|of course|certainly|absolutely|happy to help|בשמחה|בוודאי)[.!:\s]*)$/iu
const bareCitation=/^\s*(?:\[S\d+\]\s*)+$/iu

// Verify a bounded integer arithmetic equality with exact integer arithmetic.
// Fractions, symbolic mathematics and domain conditions remain the native
// calculator's responsibility. No model output is ever executed as code.
function integerExpression(input:string):bigint|undefined{
  const expr=input.replace(/\s+/gu,'').replace(/[×·]/gu,'*').replace(/−/gu,'-')
  if(expr.length>100||!/^[-+*()\d]+$/u.test(expr))return
  const tokens=expr.match(/\d+|[-+*()]/gu)??[]
  let at=0,depth=0
  const bounded=(a:bigint)=>{if(a.toString().length>70)throw Error('limit');return a}
  function atom():bigint{
    if(++depth>30)throw Error('depth')
    const token=tokens[at++]
    let result:bigint
    if(token==='+'||token==='-')result=(token==='-'?-1n:1n)*atom()
    else if(token==='('){result=sum();if(tokens[at++]!==')')throw Error('parenthesis')}
    else if(token&&/^\d{1,35}$/u.test(token))result=BigInt(token)
    else throw Error('atom')
    depth--;return bounded(result)
  }
  function product(){let v=atom();while(tokens[at]==='*'){at++;v=bounded(v*atom())}return v}
  function sum(){let v=product();while(tokens[at]==='+'||tokens[at]==='-'){const op=tokens[at++];const q=product();v=bounded(op==='+'?v+q:v-q)}return v}
  try{const value=sum();return at===tokens.length?value:undefined}catch{return undefined}
}
function arithmetic(line:string){
  // Markdown shows "- 5 + 3 = 8" as a bullet, so its dash is not a minus sign.
  const bullet=/^\s*[-*+]\s+/u.exec(line)?.[0]??''
  const body=line.slice(bullet.length)
  const match=plain(body).replace(/^\$+|\$+$/gu,'').match(/^([-+−×·*()\d\s]+)=\s*([-+−]?\d+(?:\s+\d+)*)\s*\.?$/u)
  if(!match||!/[+*×·−-]/u.test(match[1].trim().slice(1)))return
  // Spaces around operators are harmless. Between digits they may conceal a
  // missing operator or indicate a grouped number, so do not join the digits.
  if(/\d\s+\d/u.test(match[1])||/\d\s+\d/u.test(match[2]))return {kind:'ambiguous',bullet,body} as const
  const left=match[1].trim(),stated=BigInt(match[2].replace('−','-'))
  const actual=integerExpression(left);if(actual===undefined)return
  // "- 5 + 3 = -2" is only true for minus five. Close the space, otherwise the
  // reader sees a bullet followed by a false equality.
  if(bullet.trim()==='-'&&actual!==stated&&integerExpression('-'+left)===stated)return {kind:'checked',bullet,body,equal:false,negative:true,correct:'-'+left+' = '+stated} as const
  return {kind:'checked',bullet,body,equal:actual===stated,negative:false,correct:left+' = '+actual} as const
}
function sourceRefs(s:string){return [...s.matchAll(refs)].flatMap(m=>(m[0].match(/\d+/gu)??[]).map(Number))}

// One of these sentences stands above an answer about the world.
const notes={he:{source:'התייחסתי לקטעים שיכולתי לבדוק. פרטים נוספים בתשובה הם הסבר כללי שטרם אומת באופן עצמאי.',memory:'זהו הסבר לפי הידע הזמין לי במצב מקומי. לא הצלחתי לאמת את הפרטים באופן עצמאי.',
    table:'המספרים כאן הושוו לטבלה המצורפת. השאר הוא ניסוח של המודל המקומי.'},
  en:{source:'I checked the available passages. Other details are a general explanation that I could not independently verify.',memory:'This is my best explanation from the available local knowledge. I could not independently verify the details.',
    table:'The numbers here were compared with the attached table. The rest is the wording of the local model.'}}
const marks={he:' (פרט שלא אומת)',en:' (unverified detail)'}
export const provisional=(audit?:FactualAudit)=>!!audit&&audit.risk!=='ordinary'&&(audit.counts.provisional>0||audit.counts.omitted>0)
export const memoryNote=(locale:Locale)=>notes[locale].memory
export const tableNote=(locale:Locale)=>notes[locale].table
/** The local model copies the sentence and the mark from earlier answers.
 * A text without them can be reviewed again and then carries each only once. */
export function withoutNotes(text:string,keepMarks=false){
  let note:string|undefined
  for(const sentence of [...Object.values(notes.he),...Object.values(notes.en)])if(text.includes(sentence)){
    note??=sentence
    text=text.split(sentence).map((part,i)=>i?part.replace(/^[ \t]*\n{0,2}/u,''):part).join('')
  }
  if(!keepMarks)for(const mark of Object.values(marks))text=text.split(mark).join('').split(mark.trim()).join('')
  return {text,note}
}

export function reviewFactualAnswer(text:string,options:Options){
  const {risk,locale,evidence=[],revised=false,question='',showNote=true,identities=[]}=options
  const he=locale==='he', index=evidenceIndex(evidence), sourced=sourcedAbsence(index)
  const audit:FactualAudit={version:1,risk,revised,claims:[],counts:{source:0,computed:0,provisional:0,omitted:0}}
  const mark=(kind:ClaimKind,status:ClaimStatus)=>{audit.claims.push({kind,status});audit.counts[status]++}
  // Only ordinary exchanges and explicitly requested labels are exempt.
  // A short factual answer can still identify a place, entity or mechanism.
  if(!evidence.length&&(risk==='ordinary'||labelRequest.test(question.trim()))&&!detailRequest.test(question)&&/^[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+)?$/u.test(text.trim())&&!/^(?:yes|no|true|false|כן|לא|נכון|שגוי)$/iu.test(text.trim())&&claimKind(text)==='explanation')return {content:text,audit,needsReview:false}
  if(risk==='ordinary'&&plainTask(question))return {content:text,audit,needsReview:false}
  let needsReview=false,fence=false,codeFence=false,formula=false,removed=0,markedDetail=false,markedAbsence=false
  const quoted=new Set<number>()
  const quotedText=new Set<string>()
  const pendingFigures=new Set<string>()
  const figures=(value:string)=>new Set(plain(value).match(/[+−-]?\d+(?:[.,]\d+)?(?:[%‰])?/gu)??[])
  const unmatched=new Set<number>()
  const lines=text.split('\n').map(line=>{
    if(/^\s*(?:```|~~~)/u.test(line)){
      if(!fence)codeFence=/^\s*(?:```|~~~)(?:js|javascript|ts|typescript|python|py|rust|rs|sql|bash|sh|html|css|c|cpp|java|json|yaml|go|ruby|swift|kotlin)\b/iu.test(line)
      fence=!fence;return line
    }
    if(fence&&codeFence||!line.trim()||/^\s*\|[- :|]+\|\s*$/u.test(line)||noClaim.test(line))return line
    // A note added inside a displayed formula would be typeset as part of it.
    const delimiters=line.match(/\$\$|\\\[|\\\]/gu)??[],displayed=formula||delimiters.length>0
    for(const d of delimiters)formula=d==='$$'?!formula:d==='\\['
    const identity=identities.find(w=>w.line===line)
    if(identity){
      mark('mathematics','computed')
      const witnesses=index.get(normalized(line))??[]
      if(witnesses.length){
        mark('mathematics','source');quoted.add(witnesses[0]);quotedText.add(normalized(line))
        const original=plain(line)+' [S'+witnesses[0]+']'
        if(identity.kind==='counterexample')return '> '+original+'\n\n'+identity.content
        return original
      }
      return identity.content
    }
    const equation=arithmetic(line)
    if(equation){
      mark('mathematics',equation.kind==='ambiguous'?'omitted':'computed')
      const witnesses=index.get(normalized(equation.body))??[]
      let original:string|undefined
      if(witnesses.length){
        mark('mathematics','source');quoted.add(witnesses[0]);quotedText.add(normalized(equation.body))
        original=plain(equation.body)+' [S'+witnesses[0]+']'
      }
      if(equation.kind==='ambiguous'){
        const clarification=he?'לא ניתן לאמת את השוויון כי יש רווח בין ספרות. יש לכתוב כל מספר שלם בלי רווחים או להוסיף את סימן הפעולה החסר.':
          'I couldn’t verify this equality because there is a space between digits. Write each integer without spaces or add the intended operator.'
        return original?'> '+original+'\n\n'+clarification:clarification
      }
      if(original)return equation.equal?equation.bullet+original:'> '+original+'\n\n'+(he?'החישוב המדויק נותן':'The exact calculation gives')+' `'+equation.correct+'`.'
      return equation.equal?line.replace(refs,''):(equation.negative?'':equation.bullet)+equation.correct
    }
    // Keep citation suffixes bound to the preceding sentence even if ICU
    // treats the bracket as a new sentence after punctuation.
    // It also separates the closing ** after "?" and "!" from its sentence.
    const clauses:{part:string,close:string}[]=[]
    for(const part of pieces(line)){
      const before=clauses.at(-1),close=before&&/[?!.…]$/u.test(before.part)?/^(?:\*{1,3}|_{1,3})(?=\s|$)/u.exec(part)?.[0]??'':''
      if(before&&bareCitation.test(part))before.part+=part
      else if(before&&close){
        before.close+=close
        if(part.length>close.length)clauses.push({part:part.slice(close.length),close:''})
      }else clauses.push({part,close:''})
    }
    const judged=(part:string)=>{
      const kind=claimKind(part), refIds=sourceRefs(part)
      const witnesses=index.get(normalized(part))??[]
      if(witnesses.length&&!selfVerification.test(part)){
        mark(kind,'source');quotedText.add(normalized(part))
        for(const id of witnesses)quoted.add(id)
        return refIds.length&&refIds.every(id=>witnesses.includes(id))?part:part.replace(refs,'').trimEnd()+' [S'+witnesses[0]+']'+(part.endsWith(' ')?' ':'')
      }
      for(const id of refIds)if(evidence.some(s=>s.id===id))unmatched.add(id)
      const substantive=plain(part)
      if(!substantive||noClaim.test(substantive))return ''
      const absence=recordAbsence(substantive,sourced)
      if(risk==='ordinary'&&kind==='explanation'&&!refIds.length&&!absence)return part
      if(options.figures&&kind==='quantity'){mark(kind,'computed');return part}
      if(kind!=='explanation'||selfVerification.test(substantive))needsReview=true
      // A purported citation is not evidence. Drop unbound URLs and reference
      // markers; don't retain an independently unsupported absolute prediction.
      let cleaned=part.replace(refs,'').replace(link,'').replace(/\s+([.,!?])/gu,'$1').replace(/\s{2,}/gu,' ')
      if(absence){
        mark(kind==='explanation'?'reference':kind,'omitted');removed++
        const bounded=boundedAbsence(cleaned)
        if(bounded){markedAbsence=true;return bounded}
        if(markedAbsence)return ''
        markedAbsence=true
        return (he?'אין לי כאן ראיה עצמאית המאשרת את היעדר התיעוד או את אי־קיומו של הדבר.':
          'I do not have independent evidence here establishing that absence.')+(part.endsWith(' ')?' ':'')
      }
      if(kind==='implication'&&hasOverstatement(substantive)){
        mark(kind,'omitted');removed++
        const bounded=boundedContrast(cleaned)
        if(bounded){mark('explanation','provisional');return bounded}
        return ''
      }
      if(selfVerification.test(substantive)||
        (kind==='attribution'&&risk==='complex'&&question&&!detailRequest.test(question)&&!witnesses.length)||
        (kind==='reference'&&!plain(cleaned))||/^\s*(?:sources?|references?|bibliography|מקורות|ביבליוגרפיה)\s*:/iu.test(cleaned)){
        mark(kind,'omitted');removed++;return ''
      }
      if(!cleaned.trim()){mark(kind,'omitted');removed++;return ''}
      mark(kind,'provisional')
      for(const figure of figures(substantive))pendingFigures.add(figure)
      if(!markedDetail&&!displayed&&risk!=='ordinary'&&showNote&&!evidence.length&&(kind==='attribution'||kind==='quantity')&&!uncertain.test(substantive)){
        markedDetail=true
        const suffix=he?marks.he:marks.en
        return cleaned.trimEnd()+suffix+(cleaned.endsWith(' ')?' ':'')
      }
      return cleaned
    }
    return clauses.map(({part,close})=>{const kept=judged(part);return kept?kept+close:''}).join('')
  })
  let content=lines.join('\n').replace(/\n{3,}/gu,'\n\n').trim()
  if(evidence.length&&(audit.counts.provisional||removed)&&(!audit.counts.source||pendingFigures.size)){
    // A paraphrase need not establish the exact relation in its cited source.
    // Present distinct original passages, prioritizing new numeric evidence
    // and relevance. This selection is not a claim of semantic entailment.
    const focus=new Set((question+' '+text.slice(0,2500)).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])
    const hadWitness=audit.counts.source>0
    const candidates=evidence.filter(s=>!unmatched.size||unmatched.has(s.id))
      .flatMap(source=>source.text.split('\n').flatMap(pieces).map(p=>p.trim()).filter(p=>p.length>=3&&p.length<=650&&!/\[S\d+/iu.test(p)).map(p=>({source,passage:p,key:normalized(p),figures:figures(p),
        score:(p.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[]).filter(w=>focus.has(w)).length})))
    const snippets:string[]=[]
    while(snippets.length<2){
      const eligible=candidates.filter(p=>!quotedText.has(p.key)).map(p=>({p,novel:[...p.figures].filter(f=>pendingFigures.has(f)).length}))
        .filter(({p,novel})=>novel>0||!hadWitness&&!quoted.has(p.source.id))
        .sort((a,b)=>b.novel-a.novel||b.p.score-a.p.score||Number(quoted.has(a.p.source.id))-Number(quoted.has(b.p.source.id)))
      const item=eligible[0]?.p;if(!item)break
      quoted.add(item.source.id);quotedText.add(item.key);mark(claimKind(item.passage),'source')
      for(const figure of item.figures)pendingFigures.delete(figure)
      // The file of a workbook holds 8099.099999999999 where the person sees 8,099.10.
      snippets.push('> '+item.passage.replace(/(?<![\d.,])\d+\.\d{6,}(?![\d.])/gu,withoutTail).replace(/[\\*_#~|`]/gu,'\\$&')+' [S'+item.source.id+']')
    }
    if(snippets.length)content+=(content?'\n\n':'')+(he?'**קטעים מהמקור**':'**Source passages**')+'\n\n'+snippets.join('\n\n')
  }
  let note:string|undefined
  if(audit.counts.provisional||removed){
    note=notes[he?'he':'en'][options.figures?'table':evidence.length?'source':'memory']
    if(!content){
      content=he?'אין לי כרגע בסיס מספיק לתשובה מדויקת.':'I don’t have enough evidence here for a precise answer.'
    }else if(showNote&&!options.apart)content=note+'\n\n'+content
  }
  return {content,audit,needsReview,note:showNote?note:undefined}
}

// Only short, explicitly ordinary exchanges stream tokens directly. The
// complete-sentence gate prevents an unexpected factual digression being
// persisted as a draft before its status is known.
export function ordinaryStream(delta:(text:string)=>void){
  let pending='',held=false
  return (part:string)=>{
    if(held)return
    pending+=part
    const end=Math.max(pending.lastIndexOf('\n'),pending.lastIndexOf('. ')+1,pending.lastIndexOf('! ')+1,pending.lastIndexOf('? ')+1)
    if(end<=0||pending.length>8000){if(pending.length>8000)held=true;return}
    const ready=pending.slice(0,end+1);pending=pending.slice(end+1)
    for(const sentence of pieces(ready)){
      if(!/^(?:hi|hello|hey|thanks|thank you|you(?:'re| are) welcome|how (?:are you|can i help)|what can i help|nice to meet you|good (?:morning|evening|night)|שלום|היי|הי|תודה|בבקשה|בשמחה|איך אפשר לעזור|מה שלומך|בוקר טוב|ערב טוב|לילה טוב)[!?.\s]*$/iu.test(sentence.trim())){held=true;return}
      delta(sentence)
    }
  }
}

export function prefersRevision(first:ReturnType<typeof reviewFactualAnswer>,second:ReturnType<typeof reviewFactualAnswer>){
  const weight=(a:FactualAudit)=>a.claims.filter(c=>c.status==='provisional'&&c.kind!=='explanation').length+2*a.counts.omitted
  const a=weight(first.audit),b=weight(second.audit)
  return second.audit.counts.source>=first.audit.counts.source&&second.audit.counts.computed>=first.audit.counts.computed&&
    second.content.length>=Math.min(220,first.content.length*.7)&&
    (b<a||b===a&&second.audit.counts.source+second.audit.counts.computed>first.audit.counts.source+first.audit.counts.computed)
}
