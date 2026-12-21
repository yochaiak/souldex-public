import {pdfTableRequest,pdfTableAnswer,type PdfQuestion} from './dataPdfTable'
import type {DataCitation,DataPlan,DataReceipt} from './dataTypes'
import {maxDataCitations} from './dataTypes'
import type {Locale} from './kinds'
import {dataCount,sourceLocation,ocrNotice} from './dataDisplay'
import {verifyOcr,verifiedTitle} from './dataVerification'
import {verifiedArticleField} from './dataArticleFields'
import {footerPublication,publicationStamp} from './dataPublicationStamp'
import {editorialDate as latePublication} from './dataEditorial'
import {printedHeading,printedYear} from './dataPrintedIssue'
import {bibliographicYear} from './dataBibliography'
import {citationDay,citationFooter} from './dataPublicationCitation'

type Edition='online'|'print'
type Chronology='earlier'|'later'|'gap'|'before'|'after'|'days'|'range'
type Selection={index:number,version:string,heading:DataCitation}
export type DocumentRequest={kind:'documents'|'passages'|'both'|'years'|'overlap'|'pdfTable'|'articleTitle'|'articleField',pdf?:PdfQuestion,phrases:string[],plan:DataPlan,
  chronology?:Chronology,edition?:Edition,exhaustive?:boolean,selections?:Selection[],invalidSelection?:boolean}

// A discretionary break inside a word can survive copying from a PDF.
// Keep ordinary hyphens, punctuation and the original source excerpts.
const unbreak=(s:string)=>s.replace(/(?<=\p{L})\u00ad(?:\r?\n)?(?=\p{L})/gu,'')
export const documentWords=(s:string)=>unbreak(s).normalize('NFKC').toLowerCase().replace(/ß/g,'ss').replace(/ς/g,'σ')
  .normalize('NFD').replace(/[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670]/gu,'')
  .match(/[\p{L}\p{N}]+/gu)??[]
const words=documentWords
const quoted=/"([^"\r\n]+)"|“([^”\r\n]+)”|״([^״\r\n]+)״|«([^»\r\n]+)»|'([^'\r\n]+)'/gu
const documents=/^(?:(?:find|show|list|identify|show me|list the|which|what) (?:all |the )?(?:documents?|files?|papers?|articles?|reports?) (?:that |which )?(?:contain(?:ing|s)?|mention(?:ing|s)?|include[sd]?|including|with)|(?:מצא|מצאי|מצאו|הצג|הציגו|הצג לי|אילו|איזה|באילו|באיזה) (?:את )?(?:כל )?ה?(?:מסמכים|קבצים|מאמרים|דוחות) (?:ש?מכילים|ש?כוללים|ש?מזכירים|ש?בהם מופיעים|מופיעים|מופיע|מוזכרים|מוזכר|עם)) (.+)$/u
const passages=/^(?:(?:find|show|list|show me|which) (?:all |the )?(?:passages?|excerpts?|paragraphs?) (?:that )?(?:about|mention(?:ing|s)?|contain(?:ing|s)?|with)|(?:מצא|מצאי|מצאו|הצג|הציגו|הצג לי|אילו|באילו) (?:את )?(?:כל )?ה?(?:קטעים|פסקאות|ציטוטים) (?:על|בנושא|עם|ש?מכיל(?:ים|ות)|ש?מזכיר(?:ים|ות)|מופיע)) (?:את )?@$/u
const years=/^(?:(?:compare|what are|what were) (?:the )?publication years (?:of|for) @ (?:and|vs\.?|versus|with) @|(?:השווה|השווי|השוו|מהן|מה היו) (?:את )?שנות הפרסום של @ (?:ו(?:של)?|לבין|לעומת|מול)[־-]? ?@)$/u
const pair=/^(?:(?:both )?@ and @|(?:גם )?(?:את )?@ ו(?:גם |את |־|-| )?(?:את )?@)$/u

// Bind both titles before interpreting the operation. Extra filters, a
// edition must be independently identified and rechecked for each title.
function publicationOrder(pattern:string):Chronology|undefined{
  const relative=/^was @ published (before|after|earlier than|later than) @$/u.exec(pattern)??
    /^(?:האם )?@ פורסם (לפני |אחרי |מוקדם יותר מ[־-]? ?|מאוחר יותר מ[־-]? ?)@$/u.exec(pattern)
  if(relative)return /^(?:before|earlier|לפני|מוקדם)/u.test(relative[1])?'before':'after'
  const question=pattern.replace(/@,? (?:(?:or|and|versus|vs\.?|או|לבין|לעומת|מול) |(?:ו(?:של|בין)?|ל)[־-]? ?)@/u,'@')
  if(question===pattern)return
  if(/^(?:how many days apart (?:could|might) @ have been published|what is the (?:possible range|minimum and maximum gap) in days between the publication dates of @|מה(?:ו)? (?:טווח הימים האפשרי|הפער המינימלי והמקסימלי בימים) בין תאריכי הפרסום של @)$/u.test(question))return 'range'
  if(/^(?:how many (?:calendar )?days apart were @ published|how many days (?:separate|between) the publication dates of @|כמה ימים (?:עברו|מפרידים) בין (?:פרסום|תאריכי הפרסום של) @)$/u.test(question))return 'days'
  if(/^(?:how many years apart were @ published|how many years (?:apart are|separate) (?:the )?publication (?:dates|years) of @|(?:what is )?(?:the )?difference in publication years between @|(?:what is )?(?:the )?(?:difference|gap) in years between (?:the )?publication (?:dates|years) of @)$/u.test(question)||
    /^(?:כמה שנים (?:מפרידות|עברו) בין (?:פרסום |(?:שנות|תאריכי) הפרסום של )@|(?:מה(?:ו)? )?(?:הפרש|פער) (?:השנים|בשנים) בין (?:פרסום |(?:שנות|תאריכי) הפרסום של )@|בהפרש של כמה שנים פורסמו @)$/u.test(question))return 'gap'
  if(/^(?:compare (?:the )?publication dates (?:of|for) @|(?:השווה|השווי|השוו) (?:את )?תאריכי הפרסום של @)$/u.test(question))return 'earlier'
  const order=question.replace(/,? (?:and (?:by )?how many years(?: apart)?|and what is the difference in publication years|ובכמה שנים|ומה הפרש השנים)(?=$|[,:]| @)/u,'')
    .replace(/^(?:between|בין|מבין) @,? /u,'')
    .replace(/^which (?:one )?of (?:(?:the|these) (?:papers|documents|articles) )?@ /u,'which ')
    .replace(/^(איזה|מה|מי) מבין @ /u,'$1 ')
    .replace(/(?:[,:] ?| )@$/u,'')
  const en=/^(?:what|which(?: one| paper| article| document| work| report| of (?:the|these) (?:papers|documents|articles))?) was published (first|earlier|earliest|later|latest|last|most recently)$/u.exec(order)??
    /^which publication date (?:is|was) (earlier|earliest|later|latest)$/u.exec(order)??
    /^which(?: paper| article| document| work| report)? has the (earlier|earliest|later|latest) publication date$/u.exec(order)
  if(en)return /^(?:first|earlier|earliest)$/u.test(en[1])?'earlier':'later'
  const he=/^(?:(?:איזה(?: מאמר| מסמך| דוח| פרסום| משני המאמרים| משני המסמכים)?|מי|מה) פורסם |איזה תאריך פרסום (?:הוא )?)(קודם|ראשון|מוקדם יותר|אחרון|מאוחר יותר|לאחרונה)$/u.exec(order)
  if(he)return /^(?:קודם|ראשון|מוקדם יותר)$/u.test(he[1])?'earlier':'later'
}

// Count distinct documents only when the question specifies that unit.
// A request to compare topics, frequency or chronology needs other evidence.
const countEn=/^compare (?:how many (?:documents|files|papers|articles|reports) (?:mention|contain|include)|(?:the )?number of documents (?:that (?:mention|contain|include)|mentioning|containing|including)|(?:the )?document (?:mentions|counts|coverage) (?:of|for))$/u
const countHe=/^(?:בכמה (?:מסמכים|מאמרים|קבצים) (?:מוזכר(?:ים)?|מופיע(?:ים)?)|כמה (?:מסמכים|מאמרים|קבצים) (?:מזכירים|מכילים)|(?:מספר|כמות) ה?(?:מסמכים|מאמרים|קבצים) (?:[שה](?:מזכירים|מכילים)|שבהם (?:מופיע|מוזכר)))(?: את)?$/u
function compareDocuments(pattern:string){
  const parts=/^([^@]+) @([^@]+)@([^@]*)$/u.exec(pattern)
  if(!parts)return false
  const [,intro,link,end]=parts
  if(!end){
    if(countEn.test(intro))return /^ (?:and|vs\.?|versus|with|to|compared to) $/u.test(link)
    if(/^how many documents (?:mention|contain|include)$/u.test(intro))
      return /^ (?:vs\.?|versus|compared to|and how many (?:mention|contain|include)) $/u.test(link)
    if(link===' or ')return /^(?:which (?:phrase |term )?(?:appears|occurs) in more documents,?|do more documents (?:mention|contain|include))$/u.test(intro)
    if(link===' או ')return /^(?:מה|איזה ביטוי|איזה מונח) (?:מוזכר|מופיע) ביותר מסמכים,?$/u.test(intro)
    if(/^בכמה מסמכים (?:מוזכר|מופיע)$/u.test(intro))
      return /^ (?:לעומת|מול|ובכמה(?: מסמכים)?(?: מופיע| מוזכר)?) $/u.test(link)
  }
  const head=/^(?:השווה|השווי|השוו|תשווה) (?:לי )?(?:את |בין )?(.+)$/u.exec(intro)?.[1]
  if(!head||!/^ (?:ו(?:של|את)?|לעומת|מול|לבין)[־-]? ?$/u.test(link))return false
  if(end===' במסמכים')return /^(?:ה?אזכורים של|אזכורי)$/u.test(head)
  return !end&&(countHe.test(head)||/^ה?אזכורים במסמכים של$/u.test(head))
}

export function literalRequest(question:string){
  if(!question||question.length>5000||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(question))return
  const phrases:string[]=[]
  const request=unbreak(question).replace(quoted,(_,a,b,c,d,e)=>{
    phrases.push(a??b??c??d??e)
    return '\0'
  }).trim().toLowerCase().replace(/\s+/gu,' ').replace(/^(?:please |בבקשה )/u,'').replace(/\s*[.!?؟]$/u,'')
  if(request.includes('@')||!phrases.length||phrases.length>maxDataCitations||
    phrases.some(p=>p.includes('"')||p.includes('\t')||Array.from(p).length>512))return
  const needle=phrases.map(words)
  if(needle.some(a=>!a.length||a.some(w=>w.length>256))||new Set(needle.flat()).size>64||
    new Set(needle.map(n=>n.join(' '))).size!==needle.length)return
  const pattern=request.replaceAll('\0','@')
  return {pattern,phrases}
}
function requestedArticleField(pattern:string):DataPlan['articleField']{
  if(/^(?:(?:who (?:is|was)|what is the name of) (?:the )?(?:first listed author|first author(?: listed)?) (?:of|for) @|מי (?:המחבר|המחברת) (?:הראשון|הראשונה)(?: ברשימת המחברים)? של @)$/u.test(pattern))return 'firstAuthor'
  if(/^(?:(?:which|what) (?:journal|publication venue) published @|(?:which|what) journal was @ published in|what is the journal (?:of|for) @|באיזה כתב עת (?:פורסם|התפרסם) @|מהו כתב העת שבו (?:פורסם|התפרסם) @)$/u.test(pattern))return 'journal'
}
const articleTitlePattern=/^(?:(?:what(?:'s| is) (?:the )?|(?:find|show|give|identify|tell me) (?:me )?(?:the )?)(?:(?:full|complete) )?title (?:of|for) (?:the |an? )?(?:paper|article|document|report) (?:that |which )?(?:contains?|containing|includes?|including|mentions?|mentioning) (?:(?:the )?(?:passage|excerpt|phrase|quote|text) )?@|(?:מהי?|מהו|מה היא|הצג|מצא) (?:את )?ה?כותרת(?: המלאה)? של (?:ה)?(?:מאמר|מסמך|דוח) (?:ש?(?:מכיל|כולל|מזכיר)|שבו מופיע) (?:את )?(?:ה?(?:קטע|ציטוט|ביטוי|טקסט) )?@)$/u

function titleRequest(phrase:string,plan:DataPlan):DocumentRequest{
  return {kind:'articleTitle',phrases:[phrase],plan:{...plan,articleTitle:1}}
}

export function titleFollowupQuestion(question:string){
  const text=question.trim().toLowerCase().replace(/\s+/gu,' ').replace(/^(?:please |and |בבקשה |ו(?=מה))/u,'')
    .replace(/\s*[?!.؟]$/u,'')
  return /^(?:(?:what(?:'s| is) (?:the )?|(?:give|show|tell) me (?:the )?)(?:(?:full|complete) )?title of (?:the (?:paper|article|document) (?:that |which )?(?:(?:contains?|includes?) (?:this|that|the above) (?:passage|excerpt|quote|phrase)|(?:from which )?(?:this|that|the above) (?:passage|excerpt|quote) (?:came|was taken))|(?:this|that) (?:paper|article|document))|what(?:'s| is) its (?:full )?title|(?:מהי?|מהו|מה היא) ה?כותרת(?: המלאה)? של (?:ה)?(?:מאמר|מסמך)(?: הזה| שממנו (?:נלקח|לקוח) (?:הקטע|הציטוט|הביטוי) (?:הזה|הנ\x22ל)| שמכיל את (?:הקטע|הציטוט|הביטוי) הזה))$/u.test(text)
}

// Bind a pronoun only to a successful unique literal search or title proof.
export function articleTitleFollowup(question:string,previous:DocumentRequest,prior:DataReceipt):DocumentRequest|undefined{
  if(!titleFollowupQuestion(question)||!['documents','passages','articleTitle'].includes(previous.kind)||
    previous.phrases.length!==1||prior.plan.terms!==previous.plan.terms||prior.plan.kind!=='search'||
    prior.plan.table!=='*'||prior.plan.filters.length||prior.plan.comparison||prior.approximate||
    prior.fallback||!prior.complete||prior.ocrDocuments||prior.coverage?.matchedDocuments!==1||
    prior.coverage.representedDocuments!==1||!prior.citations.length||
    new Set(prior.citations.map(c=>c.id)).size!==1||
    !prior.citations.some(c=>canonical(c.text).includes(canonical(previous.phrases[0]))))return
  if(previous.kind==='articleTitle'&&(!prior.titleProof||!verifiedTitle(prior)))return
  if(previous.kind!=='articleTitle'&&prior.plan.articleTitle)return
  return titleRequest(previous.phrases[0],previous.plan)
}

export function documentRequest(question:string):DocumentRequest|undefined{
  const table=pdfTableRequest(question)
  if(table)return table
  const parsed=literalRequest(question)
  if(!parsed||parsed.phrases.length>2)return
  const {phrases}=parsed
  // Remove an edition only from a recognized publication clause. Quoted
  // titles are already opaque, so 'online' in a title cannot select it.
  const editions:Edition[]=[]
  const pattern=parsed.pattern.replace(
    /(?<=published )(?:online|in print) |(?:online |print )(?=publication (?:dates|years))|(?<=פורסם )(?:באינטרנט|באופן מקוון|בדפוס) |(?<=פרסום )(?:באינטרנט|בדפוס|המקוון) /gu,
    word=>{editions.push(/^(?:online|באינטרנט|באופן מקוון|המקוון)/u.test(word)?'online':'print');return ''})
    .replace(/(?<=published|published first|published earlier|published later|פורסם קודם|פורסם מאוחר יותר) (online|in print|באינטרנט|בדפוס)(?=,|$| @)/u,(_,word)=>{
      editions.push(word==='online'||word==='באינטרנט'?'online':'print');return ''
    })
  const tail=documents.exec(pattern)?.[1]
  const chronology=publicationOrder(pattern)
  const field=phrases.length===1?requestedArticleField(pattern):undefined
  const kind=field?'articleField':phrases.length===1&&articleTitlePattern.test(pattern)?'articleTitle':
    chronology||years.test(pattern)?'years':compareDocuments(pattern)?'overlap':tail&&pair.test(tail)?'both':tail&&/^(?:את )?@$/.test(tail)?
    'documents':passages.test(pattern)?'passages':undefined
  if(!kind||editions.length&&(kind!=='years'||editions.length!==1))return
  const terms=phrases.map(p=>'"'+p+'"').join(kind==='years'||kind==='overlap'?' OR ':' ')
  if(terms.length>4096)return
  const plan:DataPlan={kind:'search',table:'*',terms,join:'',left:'',right:'',filters:[],group:[],
    metrics:[],sort:'',descending:false,limit:0,format:'none',explain:false}
  if(kind==='articleTitle')return titleRequest(phrases[0],plan)
  if(kind==='articleField'&&field)return {kind,phrases,plan:{...plan,articleField:field}}
  if(kind==='overlap')plan.comparison='overlap'
  if(kind==='years')plan.comparison='publication'
  if((kind==='documents'||kind==='both'||kind==='passages')&&/ (?:all|כל) /u.test(pattern))
    return {kind,phrases,plan,exhaustive:true}
  if(editions.length)return {kind,phrases,plan,chronology,edition:editions[0]}
  return chronology?{kind,phrases,plan,chronology}:{kind,phrases,plan}
}

// Resolve pronouns only within the immediately preceding publication
// comparison. The caller checks the uninterrupted user/grant chain.
export function publicationFollowup(question:string,previous:DocumentRequest,prior?:DataReceipt):DocumentRequest|undefined{
  if(previous.kind!=='years'||question.length>240)return
  const text=question.trim().toLowerCase().replace(/\s+/gu,' ').replace(/^(?:please |and |בבקשה |ו(?=כמה|מי|איזה))/u,'')
    .replace(/\s*[?!.؟]$/u,'')
  const edition=/^(?:(?:use|compare) (?:the )?(online|print) (?:publication )?dates|(?:השווה|השתמש) (?:ב)?תאריכי הפרסום (באינטרנט|בדפוס))$/u.exec(text)
  if(edition)return {...previous,chronology:previous.chronology??'earlier',edition:edition[1]==='online'||edition[2]==='באינטרנט'?'online':'print'}
  // Source numbers are local to one answer. Resolve the number now, then
  // locate the exact title witness again on the checked, current receipt.
  const choice=/^(?:(?:use|choose|pick|i meant|i mean|go with) (?:the )?|(?:השתמש[וי]?|תשתמש[וי]?|בחר[וי]?|התכוונתי) [בל]?[־-]? ?)?(?:\[s(\d{1,3})\]|s(\d{1,3})|(?:source|מקור) (?:#|מספר )?(\d{1,3}))$/u.exec(text)
  if(choice&&prior?.plan?.comparison==='publication'&&prior.plan.terms===previous.plan.terms){
    const slot=Number(choice[1]??choice[2]??choice[3])-1
    const {selections=[],invalidSelection:_,...request}=previous
    const selected=selectedHeading(prior,previous.phrases,slot)
    if(!selected)return {...request,selections,invalidSelection:true}
    return {...request,selections:[...selections.filter(s=>s.index!==selected.index),selected]}
  }
  let chronology:Chronology|undefined
  if(/^(?:how many days apart (?:could|might) they have been published|what(?:'s| is) the (?:possible range|minimum and maximum gap) in days|מה(?:ו)? (?:טווח הימים האפשרי|הפער המינימלי והמקסימלי בימים))$/u.test(text))
    return {...previous,chronology:'range' as const}
  if(/^(?:how many (?:calendar )?days (?:apart(?: were they(?: published)?)?|between (?:them|the (?:two )?publication dates))|what(?:'s| is) the difference in days|כמה ימים (?:ביניהם|מפרידים ביניהם|עברו בין הפרסומים)|בכמה ימים|מה ההפרש בימים)$/u.test(text))chronology='days'
  else if(/^(?:how many years apart(?: were they published)?|what is the difference in publication years|כמה שנים מפרידות ביניהם|מה הפרש השנים)$/u.test(text))chronology='gap'
  else if(/^(?:which(?: one| paper| article)? (?:was published|came out) (?:earlier|first)|(?:מי|מה|איזה מהם|איזה מאמר) פורסם (?:קודם|ראשון))$/u.test(text))chronology='earlier'
  else if(/^(?:which(?: one| paper| article)? (?:was published|came out) (?:later|last)|(?:מי|מה|איזה מהם|איזה מאמר) פורסם (?:אחרון|מאוחר יותר))$/u.test(text))chronology='later'
  else if(!/^(?:compare their publication years|what were their publication years|מה היו שנות הפרסום שלהם)$/u.test(text))return
  return {...previous,chronology}
}

type Evidence={cite:DataCitation,ref:string,tokens:string}
const canonical=(s:string)=>' '+words(s).join(' ')+' '
function groupEvidence(citations:DataCitation[]){
  if(!Array.isArray(citations)||citations.length>maxDataCitations)throw Error('data_verification')
  const groups=new Map<string,Evidence[]>()
  for(const [i,cite] of citations.entries()){
    const rows=groups.get(cite.id)??[]
    if(!cite.id||!cite.name||!cite.location||typeof cite.text!=='string'||rows.length&&rows[0].cite.name!==cite.name)
      throw Error('data_verification')
    rows.push({cite,ref:'[S'+(i+1)+']',tokens:canonical(cite.text)})
    groups.set(cite.id,rows)
  }
  return [...groups.values()]
}
function titleWitness({cite,tokens}:Evidence,title:string){
  if(cite.issueHeader||cite.stamp||cite.editorial||cite.bibliography||citationFooter(cite))return false
  if(cite.headingMatch)return verifiedHeading(cite,title)
  if(!tokens.includes(title))return false
  // Never let a fragment at either cut edge stand in for an unseen ID.
  let text=cite.text
  if(cite.location.includes(' · +'))text=text.replace(/^[\p{L}\p{M}\p{N}]+/u,'')
  if(Array.from(cite.text).length>=600)text=text.replace(/[\p{L}\p{M}\p{N}]+$/u,'')
  return text===cite.text||canonical(text).includes(title)
}
function frontLines(c:DataCitation){
  if(c.issueHeader||c.stamp||c.editorial||c.bibliography||citationFooter(c)||!/^page [12](?: · \+\d+)?$/i.test(c.location))return []
  const lines=unbreak(c.text).split(/\r?\n/u)
  // An excerpt may begin mid-sentence or cut off a title or date. Only
  // use complete lines to bind metadata to a particular publication.
  if(c.location.includes(' · +'))lines.shift()
  if(Array.from(c.text).length>=600)lines.pop()
  return lines
}
// A mention in another paper's references is not proof of authorship.
// Require a complete heading, which can wrap over several lines.
function heading(c:DataCitation,title:string){
  if(c.headingMatch)return verifiedHeading(c,title)
  const lines=frontLines(c).map(s=>s.trim())
  for(const [i,line] of lines.entries()){
    if(headingEnd(lines,i,title)>=0)return true
    // A reference printed as a standalone line can look like a heading.
    // A complete, dated self-citation is verified separately below.
    if(bibliography.test(line)||exhibitHeading.test(line)||noticeTarget.test(line)||citationStart.test(line)||
      originalWork.test(line)&&!journalCategory.test(line))break
  }
  return lines.some((_,i)=>publicationCitation(lines,i,title,c.location))
}
// A second reader can expose ligatures, or a line boundary can split a
// word. Recheck the whole heading. Damaged glyphs also need both PDF
// title fields. Never join numbers or accept a partial heading.
function verifiedHeading(c:DataCitation,title:string){
  if(c.ocr||c.stamp||!['decoder','spacing','metadata'].includes(c.headingMatch??'')||Array.from(c.text).length>600)return false
  const target=title.trim().split(' '),joined=target.join('')
  if(target.length<5||Array.from(joined).length<24)return false
  const anchors=Array.from({length:5},(_,i)=>target.slice(Math.floor(i*target.length/5),Math.floor((i+1)*target.length/5)).join(''))
  if(new Set(anchors).size<5)return false
  if(c.headingMatch==='metadata')return printedHeading(c,target,words)
  const lines=frontLines(c)
  for(let start=0;start<lines.length;start++){
    const observed:string[]=[]
    let ligature=false
    for(let i=start;i<lines.length;i++){
      const line=i===start?lines[i].replace(/^\s*(?:title|כותרת)\s*[:：]\s*/iu,''):lines[i]
      const tokens=words(line)
      if(!tokens.length)break
      if(/[\ufb00-\ufb06]/u.test(line))ligature=true
      observed.push(...tokens)
      const text=observed.join('')
      if(!joined.startsWith(text))break
      if(text!==joined)continue
      if(observed.join(' ')===target.join(' ')){
        if(c.headingMatch==='spacing'||ligature)return true
      }else if(c.headingMatch==='spacing'&&Math.abs(observed.length-target.length)===1){
        const [long,short]=observed.length>target.length?[observed,target]:[target,observed]
        const j=short.findIndex((word,k)=>word!==long[k])
        if(j>=0&&/^\p{L}+$/u.test(short[j])&&long[j]+long[j+1]===short[j]&&
          long.slice(j+2).join(' ')===short.slice(j+1).join(' '))return true
      }
      break
    }
  }
  return false
}
function headingEnd(lines:string[],i:number,title:string){
  const line=lines[i].replace(/^\s*(?:title|כותרת)\s*[:：]\s*/iu,'')
  let part=canonical(line)
  if(part==='  '||!title.startsWith(part))return -1
  if(part===title)return i
  for(let j=i+1;j<lines.length;j++){
    part+=words(lines[j]).join(' ')+' '
    if(part===title)return j
    if(!title.startsWith(part))break
  }
  return -1
}

const onlineField=/^(?:(?:article )?(?:(?:first )?published(?: first)? (?:online|electronically)|advance (?:access|online) publication|online publication|date of online publication)\b|(?:שנת|תאריך) ה?פרסום ה?מקוון|(?:המאמר )?פורס(?:ם|מה) באינטרנט)/iu
const printField=/^(?:(?:article )?(?:first )?published(?: first)? in print\b|print publication\b|(?:(?:שנת|תאריך) ה?פרסום|(?:המאמר )?פורס(?:ם|מה)) בדפוס)/iu
const publication=/^(?:print publication (?:date|year)|(?:article )?(?:published online first|(?:first published|published(?: first)?)(?: (?:online|electronically|in print))?)(?: on)?|advance (?:access|online) publication(?: date)?|(?:first |online )?publication (?:date|year)|date of (?:first |online )?publication|(?:שנת|תאריך) ה?פרסום(?: ה?(?:ראשון|מקוון)| בדפוס)?|(?:המאמר )?פורס(?:ם|מה)(?: לראשונה| בדפוס| באינטרנט)?(?: בתאריך| בשנת)?)(?:\s*[:：–-]\s*|\s+|$)(.*)$/iu
const editorialDate=/^(?:received|submitted|revised|accepted|התקבל|הוגש|עודכן|אושר)(?:\s*[:：–-]\s*|\s+)(.+)$/iu
const months=new Map<string,number>()
'january february march april may june july august september october november december'.split(' ')
  .forEach((name,i)=>months.set(name,i+1).set(name.slice(0,3),i+1))
months.set('sept',9)
'ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר'.split(' ')
  .forEach((name,i)=>months.set(name,i+1).set('ב'+name,i+1))
const validDay=(y:string,m:number,d:number)=>m>=1&&m<=12&&d>=1&&d<=new Date(Date.UTC(Number(y),m,0)).getUTCDate()
// Some front pages append a DOI to the labeled date. Accept only a whole
// terminal resolver link. No arbitrary URL, query, fragment or trailing text
// may be discarded, and the identifier itself is never a date source.
const trailingDoi=/(?:,\s*|\s+)https?:\/\/(?:dx\.)?doi\.org\/10\.\d{4,9}\/[a-z0-9][-a-z0-9._;():]*(?:\/[a-z0-9][-a-z0-9._;():]*)*$/iu
// A complete, separately labeled identifier is a neighboring field. Its
// digits cannot supply a missing date, even if it ends in a plausible year.
const doiColumn=/^doi(?:\s*[:：]\s*|\s+)(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/[a-z0-9][-a-z0-9._():]*(?:\/[a-z0-9][-a-z0-9._():]*)*$/iu
type Calendar={year:string,month?:number,day?:number,ambiguous?:[number,number]}
function calendar(text:string):Calendar|undefined{
  let date=text.replace(trailingDoi,'').toLowerCase().replace(/\.$/u,'')
  const ordinal=date.match(/\b(\d{1,2})(st|nd|rd|th)\b/u)
  if(ordinal){
    const day=+ordinal[1]
    const suffix=day>=11&&day<=13?'th':({1:'st',2:'nd',3:'rd'} as Record<number,string>)[day%10]??'th'
    if(ordinal[2]!==suffix)return
    date=date.replace(ordinal[0],ordinal[1])
  }
  if(/^[12]\d{3}$/u.test(date))return {year:date}
  const iso=date.match(/^([12]\d{3})([-/.])(\d{1,2})\2(\d{1,2})$/u)
  if(iso)return validDay(iso[1],+iso[3],+iso[4])?{year:iso[1],month:+iso[3],day:+iso[4]}:undefined
  const numeric=date.match(/^(\d{1,2})([-/.])(\d{1,2})\2([12]\d{3})$/u)
  if(numeric){
    const a=+numeric[1],b=+numeric[3],year=numeric[4]
    const md=validDay(year,a,b),dm=validDay(year,b,a)
    // The language of the question does not establish the source's date convention.
    if(md&&dm&&a!==b)return {year,ambiguous:[a,b]}
    if(md||dm)return {year,month:md?a:b,day:md?b:a}
    return
  }
  const named=date.match(/^(?:(\d{1,2})\s+)?(\p{L}+)\.?(?:\s+(\d{1,2}),?)?\s+([12]\d{3})$/u)
  if(named&&!(named[1]&&named[3])){
    const year=named[4],month=months.get(named[2]),raw=named[1]??named[3]
    const day=raw===undefined?undefined:Number(raw)
    if(month&&validDay(year,month,day??1))return {year,month,day}
  }
}
function dateText({year,month,day}:Calendar){
  return [year,month,day].filter(Boolean).map(n=>String(n).padStart(2,'0')).join('-')
}
function incompatible(a:Calendar,b:Calendar){
  if(a.year!==b.year)return true
  if(a.ambiguous||b.ambiguous){
    const [x,y]=(a.ambiguous??b.ambiguous)!
    const other=a.ambiguous?b:a
    if(other.ambiguous)return !other.ambiguous.includes(x)||!other.ambiguous.includes(y)
    return !!other.month&&!(other.month===x&&(!other.day||other.day===y)||other.month===y&&(!other.day||other.day===x))
  }
  return !!(a.month&&b.month&&a.month!==b.month||a.day&&b.day&&a.day!==b.day)
}
// Compare at the common precision. Only two complete dates can prove a tie.
function dateOrder(a:Calendar,b:Calendar){
  if(a.year!==b.year)return Number(a.year)-Number(b.year)
  if(!a.month||!b.month)return
  if(a.month!==b.month)return a.month-b.month
  if(a.day&&b.day)return a.day-b.day
}

// Bound the possible distance using only the precision shown to the user.
// A missing month spans its whole year. UTC avoids daylight-saving shifts.
function publicationWindow({year,month,day}:Calendar){
  const first=Date.UTC(+year,(month??1)-1,day??1)
  const last=day?first:Date.UTC(+year,month??12,0)
  return [first/86400000,last/86400000]
}

function editorialHistory(lines:string[],index:number,fields:string[]){
  const events=fields.filter(field=>editorialDate.test(field))
  if(!events.length){
    // Only whole, immediately adjoining editorial fields. A cut or
    // unrelated line cannot supply or order an editorial event.
    for(let i=index-1;i>=0&&events.length<3;i--){
      const date=editorialDate.exec(lines[i])?.[1]
      if(!date||!calendar(date))break
      events.unshift(lines[i])
    }
  }
  return events.map(field=>({date:calendar(editorialDate.exec(field)![1])!,
    stage:/^(?:received|submitted|התקבל|הוגש)/iu.test(field)?0:/^(?:revised|עודכן)/iu.test(field)?1:2}))
}
function reversedHistory(events:ReturnType<typeof editorialHistory>,released:Calendar){
  // Multi-column reading order need not be chronological. Require a
  // feasible assignment across labeled stages. A standalone revision
  // may describe a later edition or update, so it needs a submission
  // or acceptance witness before it constrains the publication claim.
  const history=events.some(event=>event.stage!==1)?events:[]
  const ordered=[...history,{date:released,stage:3}]
  let previous=-Infinity
  for(let stage=0;stage<=3;stage++){
    let earliest=previous
    for(const {date} of ordered.filter(event=>event.stage===stage)){
      let [first,last]=publicationWindow(date)
      if(date.ambiguous){
        // Both interpretations are valid calendar dates. An ambiguous
        // field permits those two days, not every day of the year or
        // every day between them. This check never chooses a display date.
        const [a,b]=date.ambiguous
        const x=Date.UTC(+date.year,a-1,b)/86400000,y=Date.UTC(+date.year,b-1,a)/86400000
        first=Math.min(x,y)
        last=Math.max(x,y)
      }
      if(last<previous)return true
      const feasible=date.ambiguous&&first<previous?last:Math.max(previous,first)
      earliest=Math.max(earliest,feasible)
    }
    // Events sharing one stage need not be in text order. Advance only
    // after every event in that stage has a feasible date.
    previous=earliest
  }
  return false
}


// Lowercase “published” may continue a sentence across a line break. Treat
// short parenthesized reference lists as prose only after an auxiliary verb.
// Years, explicit field separators and qualified date labels remain visible.
function proseContinuation(prior:string,line:string){
  if(!/\p{Ll}\s*$/u.test(prior)||!/^published \p{Ll}/u.test(line)||
    /^published (?:first|online|electronically|on|date|year)\b/iu.test(line)||/[:：]/u.test(line))return false
  if(/\b(?:the|this|that|a|an)\s*$/u.test(prior)&&/^published (?:article|report|paper|document|work|version)\.$/u.test(line))return true
  const prose=/\b(?:have|has|had) been\s*$/u.test(prior)?
    line.replace(/\(\d{1,3}(?:, \d{1,3})+\)/gu,' '):line
  // A search cutoff followed by a restrictive clause describes other
  // publications. It does not state when this document appeared.
  const cutoff=/^published (?:until|till|through|before|after|since|up to) (.{1,25}) (?:that|which) \p{Ll}[^:：]+$/u.exec(line)
  if(cutoff&&calendar(cutoff[1])?.day&&!/\b(?:publication|published)\b/iu.test(line.slice(10)))return true
  return !/\d/u.test(prose)&&words(prose).length>=4
}
// A notice and the work it amends can share a page, even a publication
// label. Restrict notice markers to headings and structured labels. Words
// such as “correction” and “references” also occur in ordinary titles.
const noticeHeading=/^(?:(?:title|כותרת)\s*[:：]\s*)?(?:(?:(?:author|publisher|editorial)(?:['’]s)? )?(?:correction|erratum|errata|corrigendum|addendum|retraction|expression of concern)(?: note| notice)?|notice of (?:correction|retraction|republication)|rectificatif|correcci[oó]n|corre[cç][aã]o|korrektur|errata corrige|(?:הודעת )?(?:תיקון|משיכה|ביטול|הסרה)(?: המחבר(?:ים)?| המערכת)?)(?=$|\s*[:：–—]| to\b| (?:of|for|ל)\s*[:：]| ל[־-])/iu
const bibliography=/^(?:references|bibliography|מקורות|ביבליוגרפיה|רשימת מקורות)\s*[:：]?$/iu
const exhibitHeading=/^(?:(?:supplementary )?(?:table|figure|fig\.?|box|exhibit|appendix) (?:[a-z]?\d{1,4}|[a-z])|(?:טבלה|איור|תרשים|נספח) (?:\d{1,4}|[א-ת]{1,2}))(?=$|[\s.:：–—-])/iu
// Multiple excerpts can cover the same physical line. A shorter citation
// must not lose an exhibit boundary present in a longer overlapping one.
// Codepoint positions are used only when the original line text survives
// the front-page excerpt policy unchanged.
function frontLineKeys(c:DataCitation){
  const lines=frontLines(c)
  const page=/^page ([12])(?: · \+(\d+))?$/u.exec(c.location)
  if(!page||unbreak(c.text)!==c.text||/\r/u.test(c.text))return []
  let offset=Number(page[2]??0)
  const positions=c.text.split('\n').map(line=>{
    const at=offset
    offset+=Array.from(line).length+1
    return at
  })
  const skip=c.location.includes(' · +')?1:0
  return lines.map((line,i)=>page[1]+'/'+positions[i+skip]+'\0'+line)
}
function exhibitLines(rows:Evidence[],title:string){
  const keys=new Set<string>()
  for(const {cite} of rows){
    const lines=frontLines(cite).map(s=>s.trim().replace(/\s+/gu,' '))
    const physical=frontLineKeys(cite)
    let inside=false
    for(const [i,line] of lines.entries()){
      if(exhibitHeading.test(line)&&headingEnd(lines,i,title)<0)inside=true
      if(inside&&physical[i]!==undefined)keys.add(physical[i])
    }
  }
  return keys
}
const journalCategory=/^original (?:article|paper)$/iu
const originalWork=/^(?:(?:the )?(?:original|corrected|retracted|cited|related) (?:article|paper|work|version|publication)(?:$|\s*[:：–—]| (?:was|is|of)\b)|(?:ה?מאמר|ה?פרסום|ה?מסמך) המקורי(?:$|\s*[:：]| פורסם))/iu
const noticeTarget=/^(?:(?:(?:author|publisher)(?:['’]s)? )?(?:correction|erratum|corrigendum|addendum|retraction|expression of concern)(?: note| notice)? (?:to|of|for)\b|(?:הודעת )?(?:תיקון|משיכה|ביטול|הסרה) ל(?:[־-]|מאמר|פרסום|:)|(?:rectificatif [aà]|correcci[oó]n (?:a|de)|corre[cç][aã]o (?:a|de)|korrektur zu)(?=$|\s|:))/iu
const citationStart=/^(?:citation|cite (?:this (?:article|work|paper)|as)|ציטוט|כיצד לצטט)\s*[:：]/iu

// Some first pages put the full title between the author initials and
// the journal line. Require the entire labeled citation, a DOI, and an
// ordered editorial history ending in a separate publication date.
function coverCitation(lines:string[],index:number,title:string){
  if(index<4||!/^citation:\s+\p{L}/iu.test(lines[0]))return false
  const date=(i:number,label:RegExp)=>calendar(label.exec(lines[i]??'')?.[1]??'')
  const published=date(index,publication)
  const accepted=date(index-1,/^accepted:\s+(.+)$/iu)
  const revision=/^revised:/iu.test(lines[index-2])
  const revised=revision?date(index-2,/^revised:\s+(.+)$/iu):accepted
  const start=index-(revision?3:2)
  const received=date(start,/^received:\s+(.+)$/iu)
  if(!published?.day||!accepted?.day||!revised?.day||!received?.day||
    dateText(received)>dateText(revised)||dateText(revised)>dateText(accepted)||dateText(accepted)>dateText(published))return false
  const citation=lines.slice(0,start)
  const editors=citation.findIndex(line=>/^(?:academic )?editors?:/iu.test(line))
  if(editors!==-1){
    const field=citation.splice(editors)
    if(field.length>2||!/^(?:academic )?editors?: [\p{L}\p{M} .,’'&-]{2,140}$/iu.test(field.join(' ')))return false
  }
  // A broken URL may wrap at the scheme or immediately before its DOI.
  const last=citation.pop()
  if(!last)return false
  const prefix=citation.at(-1)??''
  const line=/(?:https?:\/\/|https?:\/\/(?:dx\.)?doi\.org\/)$/iu.test(prefix)?citation.pop()!+last:last
  const issue=/^\p{L}[\p{L}\p{M} ,’'&-]{1,100} ([12]\d{3}), [1-9]\d{0,4}, [1-9]\d{0,9}\. (https?:\/\/\S+)$/iu.exec(line)
  if(/^(?:references?|related|original|cited|correction|erratum|retraction)\b/iu.test(line)||
    issue?.[1]!==published.year||!trailingDoi.test(' '+issue[2]))return false
  if(!citation.length||citation.some(s=>!s||bibliography.test(s)||noticeHeading.test(s)||originalWork.test(s)))return false
  let body=citation.join(' ').replace(/^citation:\s+/iu,'')
  // Only strip complete author records. A surname, initials, or subtitle
  // omitted from the visible page must never produce an inferred title.
  for(;;){
    const author=/^\p{L}[\p{L}\p{M} ’'-]{0,59}, (?:\p{Lu}\.){1,6}(;?) /u.exec(body)
    if(!author)return false
    body=body.slice(author[0].length)
    if(!author[1])break
  }
  return !noticeHeading.test(body)&&!originalWork.test(body)&&/[.?!]$/u.test(body)&&canonical(body)===title
}

// Editorials may print a publication date without a submission history.
// Match a complete self-citation to its first-page running header. The
// two dates, both DOI links, electronic locator and journal must agree.
function linkedCitation(lines:string[],index:number,title:string){
  const header=/^([\p{L}\p{M} .&'’-]{2,100}) \| (https?:\/\/\S+) (.{8,24}) 1 \/ [1-9]\d{0,3}$/iu.exec(lines[0])
  if(!header||!trailingDoi.test(' '+header[2]))return false
  const release=calendar(/^published:\s+(.+)$/iu.exec(lines[index])?.[1]??'')
  const printed=calendar(header[3])
  if(!printed?.day||!release?.day||incompatible(printed,release))return false
  const start=lines.findIndex(line=>/^citation: /iu.test(line))
  const editor=lines.findIndex(line=>/^editors?: /iu.test(line))
  if(start<1||editor<=start||index<=editor||index-editor>2||
    !lines.slice(1,start).every(s=>/^(?:open access|[a-z]?\d{8,18})$/iu.test(s))||
    !/^editors?: [\p{L}\p{M} .,’'&-]{2,100}(?:: [\p{L}\p{M} .,’'&-]{2,100})?$/iu.test(lines.slice(editor,index).join(' ')))return false
  const record=lines.slice(start,editor).join(' ')
  const link=record.search(/ https?:\/\//iu)
  if(link<0||record.slice(link+1).replace(/ /gu,'')!==header[2])return false
  const body=/^citation: [\p{L}\p{M} .’'-]+, [\p{L}\p{M} .,’'-]+ \(([12]\d{3})\) (.+)\. ([\p{L}\p{M} &'’-]+) [1-9]\d{0,4}\([1-9]\d{0,3}\): e(\d{4,14})\.$/iu.exec(record.slice(0,link))
  if(!body||body[1]!==release.year||canonical(body[2])!==title||noticeHeading.test(body[2])||
    originalWork.test(body[2])||!header[2].endsWith('.'+body[4]))return false
  const journal=words(header[1]),short=words(body[3])
  return journal.length===short.length&&journal.every((word,i)=>word===short[i]||
    short[i].length>=3&&word.startsWith(short[i]))
}

// A front-matter citation can identify the article when the heading was
// split or is a correction. Its bibliographic year never supplies a date.
// Require an independently dated editorial history, the complete title
// immediately after the same year and the citation's own DOI.
function publicationCitation(lines:string[],index:number,title?:string,location?:string){
  if(index<2||!publication.test(lines[index])||lines.slice(0,index).some(s=>bibliography.test(s)||originalWork.test(s)||noticeTarget.test(s)))return false
  if(location==='page 1'&&title&&coverCitation(lines,index,title))return true
  if(location&&/^page 1(?: · \+\d+)?$/u.test(location)&&title&&linkedCitation(lines,index,title))return true
  const published=calendar(publication.exec(lines[index])![1])
  const accepted=calendar(/^(?:accepted|אושר)[:：\s]+(.+)$/iu.exec(lines[index-1])?.[1]??'')
  const received=calendar(/^(?:received|submitted|התקבל|הוגש)[:：\s]+(.+)$/iu.exec(lines[index-2])?.[1]??'')
  if(!published?.day||!accepted?.day||!received?.day||dateText(received)>dateText(accepted)||dateText(accepted)>dateText(published))return false
  const label=/^(?:citation|cite this (?:article|paper|work)|ציטוט|כיצד לצטט)(?:\s*[:：]\s*(.*))?$/iu
  const after=label.test(lines[index+1]??'')
  const start=after?index+1:lines.findIndex(line=>label.test(line))
  if(start<0||!after&&start>=index-2)return false
  const block=lines.slice(start,after?undefined:index-2)
  block[0]=label.exec(block[0])![1]??''
  // A resolver URL can wrap immediately before the identifier.
  const split=block.findIndex((line,i)=>/https?:\/\/(?:dx\.)?doi\.org\/$/iu.test(line)&&/^10\.\d{4,9}\//u.test(block[i+1]??''))
  if(split>=0)block.splice(split,2,block[split]+block[split+1])
  const end=block.findIndex(line=>doiColumn.test(line)||trailingDoi.test(' '+line))
  if(end<1||block.slice(1,end).some(line=>!line.trim()||label.test(line)||bibliography.test(line)))return false
  const citation=block.slice(0,end+1).join(' ').trim()
  const entry=/^(?=[^()]*\p{L})[^():：\[\]]+\(([12]\d{3})\)\s+(.+)$/u.exec(citation)
  if(!entry||entry[1]!==published.year)return false
  for(const boundary of entry[2].matchAll(/[.!?](?=\s|$)/gu)){
    const candidate=entry[2].slice(0,boundary.index)
    if(title?canonical(candidate)===title:words(candidate).length>=3)return true
  }
  return false
}

// A work can be mentioned as a heading inside another article. Keep both
// candidates ambiguous unless each has a distinct primary citation and
// the second occurrence is exclusively on page two.
function primaryTitle(rows:Evidence[],title:string){
  if(rows.some(r=>r.cite.ocr||r.cite.incompleteMetadata))return
  const cover=rows.filter(r=>/^page 1(?: |$)/u.test(r.cite.location))
  const evidence=cover.map(r=>frontLines(r.cite))
  if(evidence.some(lines=>lines.some((_,i)=>publicationCitation(lines,i,title))))return 'self'
  if(!cover.some(r=>titleWitness(r,title))&&evidence.some(lines=>lines.some((_,i)=>publicationCitation(lines,i))))return 'other'
}

// Enumerate the same choices when prompting, interpreting a reply and
// rechecking the current result. A page-two mention known to belong to
// another work must never become a selectable publication.
function titleCandidates(docs:Evidence[][],title:string,total:number|undefined,union:number){
  const witnesses=docs.filter(rows=>rows.some(r=>titleWitness(r,title)))
  if(total===undefined?docs.length!==union:witnesses.length!==total)return
  const hits=witnesses.flatMap(doc=>{
    const match=doc.find(r=>heading(r.cite,title))
    return match?[{doc,match}]:[]
  })
  if(hits.length<2)return {hits,witnesses}
  const primary=hits.map(({doc})=>primaryTitle(doc,title))
  const self=primary.indexOf('self')
  if(self>=0&&primary.every((kind,i)=>i===self||kind==='other'))return {hits:[hits[self]],witnesses}
  return {hits,witnesses,choices:hits.filter((_,i)=>primary[i]!=='other').map(hit=>hit.match)}
}

function selectedHeading(prior:DataReceipt,phrases:string[],slot:number):Selection|undefined{
  if(!prior.coverage||!prior.phraseDocuments||!prior.citations?.[slot]||!prior.complete||prior.approximate)return
  const docs=groupEvidence(prior.citations)
  const indices=phrases.flatMap((phrase,index)=>{
    const candidates=titleCandidates(docs,canonical(phrase),prior.phraseDocuments![index],prior.coverage!.matchedDocuments)
    return candidates?.choices?.some(r=>r.cite===prior.citations[slot])?[index]:[]
  })
  if(indices.length===1)return {index:indices[0],version:prior.version,heading:structuredClone(prior.citations[slot])}
}

function sameHeading(a:DataCitation,b:DataCitation){
  return a.id===b.id&&a.name===b.name&&a.section===b.section&&a.passage===b.passage&&
    a.location===b.location&&a.text===b.text&&a.headingMatch===b.headingMatch&&a.ocr===b.ocr&&
    a.pdfTitle?.info===b.pdfTitle?.info&&a.pdfTitle?.xmp===b.pdfTitle?.xmp
}

function noticeType(label:string){
  if(/retraction|משיכה|ביטול|הסרה/iu.test(label))return 'retraction'
  if(/correction|errat|corrigendum|rectificatif|correcci[oó]n|corre[cç][aã]o|korrektur|תיקון/iu.test(label))return 'correction'
  return label.toLowerCase().match(/addendum|expression of concern|republication/u)?.[0]
}

// Remove only an explicit subject, leaving the complete publication label
// and date to the same strict parser used for ordinary articles.
function noticePublication(line:string){
  return line
    .replace(/^(?:(?:this|the) )?(?:(?:author|publisher) )?(?:correction|erratum|corrigendum|addendum|retraction|expression of concern|notice)(?: notice| note)? (?:was )?(?=(?:first )?published\b|publication (?:date|year)\b)/iu,'')
    .replace(/^(publication (?:date|year)|date of publication) of (?:(?:this|the) )?(?:notice|correction|erratum|corrigendum|addendum|retraction)(?=\s*[:：])/iu,'$1')
    .replace(/^(?:הודעת )?ה?(?:תיקון|משיכה|ביטול|הסרה|הודעה)(?: ז[וה])? (?=פורס(?:ם|מה))/u,'')
    .replace(/^((?:שנת|תאריך) ה?פרסום)(?: של)? (?:הודעת )?ה?(?:תיקון|משיכה|ביטול|הסרה|הודעה)(?: ז[וה])?(?=\s*[:：])/u,'$1')
}
type DateSource=Calendar&{ref:string,edition?:Edition,basis?:'imprint'|'online'|'image'|'print',support?:string[]}
type Publication={date?:DateSource,editions?:{online:DateSource,print:DateSource},problem?:'ocr'|'related'|'unreadable'|'conflicting'|'missing'|'posted'|'issue'|'edition'|'differentYears'|'history',
  evidence?:string[],disagreement?:[DateSource,DateSource]}
type TitleBinding=Publication&({id:string,ref:string,reason?:never,choices?:never}|{reason:string,id?:never,ref?:never,choices?:Evidence[]})

function disagree(a:DateSource,b:DateSource):Publication{
  return {problem:'conflicting',disagreement:[a,b]}
}

function validIssn(line:string){
  const id=/^(?:ISSN[: ]+)?(\d{4})-(\d{3}[\dX])(?=$|\s|\/)/iu.exec(line)
  if(!id)return false
  const digits=id[1]+id[2].toUpperCase()
  return digits!=='00000000'&&[...digits].reduce((sum,c,i)=>sum+(8-i)*(c==='X'?10:Number(c)),0)%11===0
}

// An article release must be a complete date within the editorial history
// or a journal masthead. Generic availability of files or data never counts.
function onlineRelease(lines:string[],i:number,first:boolean){
  const row=lines[i].split(/\s*[|•·;\u0002]\s*| \/ /u)
  const label=/^(?:available online|זמין באינטרנט)[:：\s]+(.+)$/iu.exec(row.at(-1)!)
  if(!label)return
  const release=calendar(label[1])
  if(!release?.day)return
  if(first&&i===1&&row.length===1&&
    /^[\p{L}][\p{L}\p{M} .,'’&:–-]{1,120} \d{1,5} \([12]\d{3}\) [a-z]?\d{3,10}$/iu.test(lines[0])&&validIssn(lines[2]??''))return release
  const history=row.length>1?row.slice(0,-1):[lines[i-1]??'']
  if(!/^(?:accepted|אושר)[:：\s]/iu.test(history.at(-1)!))return
  if(history.length===1){
    let j=i-2
    if(/^received in revised form[:：]?$/iu.test(lines[j-1]??'')){
      history.unshift('Revised '+lines[j])
      j-=2
    }else if(/^(?:revised|revision received|עודכן)[:：\s]/iu.test(lines[j]??'')){
      history.unshift(lines[j--])
    }
    // A clipped excerpt may preserve a complete revision and acceptance
    // but omit the original submission. Check it as well when present.
    if(history.length===1||/^(?:received|submitted|התקבל|הוגש)[:：\s]/iu.test(lines[j]??''))
      history.unshift(lines[j]??'')
  }
  if(!/^(?:received|submitted|revision received|revised|התקבל|הוגש|עודכן)[:：\s]/iu.test(history[0]))return
  let next=release
  for(const field of history.reverse()){
    const event=calendar(/^(?:received|submitted|revised|revision received|accepted|התקבל|הוגש|עודכן|אושר)[:：\s]+(.+)$/iu.exec(field)?.[1]??'')
    if(!event?.day||dateText(event)>dateText(next))return
    next=event
  }
  return release
}

const identifier=(s:string)=>doiColumn.test(s)||trailingDoi.test(' '+s)&&/^https?:\/\/\S+$/iu.test(s)
const doiToken=/10\.\d{4,9}\/[a-z0-9][-a-z0-9._;():]*(?:\/[a-z0-9][-a-z0-9._;():]*)*$/iu
function identifierKey(text:string){
  const field=identifier(text)?text:trailingDoi.exec(text)?.[0]
  return field?.match(doiToken)?.[0].toLowerCase()
}

// A separately printed article identifier must be near the entire
// heading, outside exhibits, citations or body sections. Never promote
// a DOI attached to the date being tested into its own corroboration.
function articleIdentifiers(rows:Evidence[],title:string){
  const ids=new Set<string>()
  const boundary=(line:string)=>bibliography.test(line)||exhibitHeading.test(line)||citationStart.test(line)||
    noticeTarget.test(line)||originalWork.test(line)&&!journalCategory.test(line)||
    /^(?:abstract|summary|introduction|methods|results|discussion|conclusions?|תקציר|מבוא|שיטות|תוצאות|דיון)[:：]?$/iu.test(line)
  for(const {cite} of rows){
    if(cite.headingMatch||!/^page 1(?: · \+\d+)?$/u.test(cite.location))continue
    const lines=frontLines(cite).map(s=>s.trim().replace(/\s+/gu,' '))
    for(const [i,line] of lines.entries()){
      const end=headingEnd(lines,i,title)
      if(end<0){
        if(boundary(line))break
        continue
      }
      for(const [start,step] of [[i-1,-1],[end+1,1]]){
        for(let j=start,n=0;j>=0&&j<lines.length&&n<4;j+=step,n++){
          if(boundary(lines[j]))break
          if(identifier(lines[j])){
            const key=identifierKey(lines[j])
            if(key)ids.add(key)
          }
        }
      }
      break
    }
  }
  return ids
}

// A two-column publication header can put the journal and volume on
// the date line. A notice must identify itself separately from the work
// it amends, with distinct identifiers for the two works.
function headerDate(lines:string[],title:string,notice:boolean){
  const row=/^(published online[:：\s]+.{6,25}?) \p{L}[\p{L}\p{M} .,'’&:–-]{1,120}, ([12]\d{3}), Vol(?:ume)?\.? \d{1,5}, (?:No\.?|Issue) \d{1,4} \d{1,6}$/iu.exec(lines[0])
  if(!row||!identifier(lines[1]??'')||lines.length<3)return
  const date=calendar(publication.exec(row[1])?.[1]??'')
  const end=headingEnd(lines,2,title)
  if(end<0||!date?.day||date.year!==row[2])return
  if(notice){
    const target=lines[end+1]??''
    const primary=lines[1].match(/10\.\d{4,9}\/\S+/u)?.[0]
    if(!primary||!trailingDoi.test(target)||target.toLowerCase().includes(primary.toLowerCase()))return
  }
  return row[1]
}

// A volume and article identifier in the running publication header can
// establish a bibliographic year. Require its DOI in the same block, and
// never use a copyright, a bare issue, a reference or digits from the DOI.
function imprint(lines:string[],i:number){
  const line=i&&lines[i].startsWith('(')?lines[i-1]+' '+lines[i]:lines[i]
  const match=/^(\p{L}[\p{L}\p{M} .,'’&:–-]{1,140}?)\s*(?:\|\s*)?\(([12]\d{3})\)\s*[1-9]\d{0,4}:[1-9]\d{0,8}(?:\s+(.+))?$/u.exec(line)
  if(!match||/^(?:references?|bibliography|cited|citation|original |related |מקורות|ציטוט)/iu.test(match[1]))return
  const tail=match[3]
  if(tail&&!tail.startsWith('|')){
    // Two side-by-side masthead columns can repeat the journal name.
    const columns=/^([^|:]{2,140}) (https?:\/\/\S+)(?: (?:www\.)?[\w.-]+\.[a-z]{2,}\/[\w./-]*)?$/iu.exec(tail)
    if(columns&&(' '+match[1]).endsWith(' '+columns[1])&&identifier(columns[2]))return {year:match[2],doi:identifierKey(columns[2])}
    return
  }
  const doi=tail?.replace(/^\| */u,'').replace(/ [1-9]\d?$/u,'')??lines[i+1]??''
  if(identifier(doi))return {year:match[2],doi:identifierKey(doi)}
  const repeated=/^(https?:\/\/\S+) (.{3,120})$/iu.exec(doi)
  if(repeated&&identifier(repeated[1])&&(' '+match[1]).endsWith(' '+repeated[2]))return {year:match[2],doi:identifierKey(repeated[1])}
}

// A correction may print two real publication years. Only its own
// masthead can establish the notice's year. Prove that the identifier
// differs from the one in the explicitly labelled correction target.
function noticeImprint(rows:Evidence[],title:string,notice:string):Publication|undefined{
  const targets=new Map<string,string>()
  const sources=new Map<string,DateSource>()
  for(const {cite,ref} of rows){
    if(cite.headingMatch||!/^page 1(?: |$)/u.test(cite.location))continue
    const lines=frontLines(cite).map(s=>s.replace(/\s+/gu,' ').trim())
    for(const [i,line] of lines.entries()){
      if(bibliography.test(line)||exhibitHeading.test(line)||citationStart.test(line))break
      const marker=line.replace(/^this is (?:a|an) /iu,'')
      if(noticeType(marker)===notice&&headingEnd(lines,i,title)<0&&
          (noticeTarget.test(marker)||noticeHeading.test(marker)&&/\([12]\d{3}\) \d+:\d+$/u.test(marker))){
        const scope=noticeTarget.test(marker)&&marker!==line?6:2
        const work=lines.slice(i,i+scope).join(' ').match(/\b10\.\d{4,9}\/[a-z0-9._/-]+/iu)?.[0]
        if(work)targets.set(work.toLowerCase().replace(/[.,]+$/u,''),ref)
      }
      if(noticeHeading.test(line)||noticeTarget.test(line))continue
      const volume=cite.location==='page 1'&&i<6?imprint(lines,i):undefined
      const footer=/^\p{L}[\p{L}\p{M} .,'’&–-]{2,100}, ([12]\d{3}), ([a-z][a-z0-9.-]{3,30})$/iu.exec(line)
      if(!volume&&!footer)continue
      const id=([line,lines[i+1]??''].join(' ').match(/\b10\.\d{4,9}\/[a-z0-9._/-]+/iu)?.[0]??'')
        .toLowerCase().replace(/[.,]+$/u,'')
      if(!id||lines.slice(0,i).some(s=>noticeTarget.test(s)||originalWork.test(s)))continue
      if(footer&&(!id.endsWith('/'+footer[2].toLowerCase())||!identifier(lines[i+1]??'')||
        i+2<lines.length&&noticeType(lines[i+2])!==notice))continue
      const year=volume?.year??footer![1]
      const prior=sources.get(id)
      if(prior&&prior.year!==year)return disagree(prior,{year,ref})
      sources.set(id,{year,ref,basis:'imprint'})
    }
  }
  if(targets.size!==1||sources.size!==1)return
  for(const [id,date] of sources)if(!targets.has(id))return {date:{...date,support:[...targets.values()]}}
}

function articleMetadata(rows:Evidence[],ownIdentifiers:Set<string>,exhibits:Set<string>):Publication|undefined{
  let year:DateSource|undefined,online:DateSource|undefined,footer:DateSource|undefined,misaligned:string|undefined
  const hasImage=rows.some(r=>r.cite.stamp&&!r.cite.stamp.footer)
  const header=rows.find(({cite})=>{
    if(cite.location!=='page 1'||cite.stamp||cite.headingMatch)return false
    const line=(frontLines(cite)[0]??'').trim().replace(/^article\s+/iu,'')
    const id=identifier(line)?identifierKey(line):undefined
    return !!id&&(!ownIdentifiers.size||ownIdentifiers.size===1&&ownIdentifiers.has(id))
  })
  for(const {cite,ref} of rows){
    if(cite.stamp||cite.editorial||cite.bibliography||cite.headingMatch||!/^page 1(?: · \+\d+)?$/u.test(cite.location))continue
    const lines=frontLines(cite).map(line=>line.trim().replace(/\s+/gu,' '))
    const physical=frontLineKeys(cite)
    for(const [i,line] of lines.entries()){
      if(exhibitHeading.test(line)||exhibits.has(physical[i])){
        if(lines.slice(i).some((_,offset)=>imprint(lines,i+offset)))misaligned=ref
        break
      }
      if(bibliography.test(line)||originalWork.test(line)||noticeTarget.test(line)||citationStart.test(line))break
      const release=onlineRelease(lines,i,cite.location==='page 1')
      if(release){
        if(online&&incompatible(online,release))return disagree(online,{...release,ref})
        online??={...release,ref,basis:'online'}
      }
      // Some running imprints separate a DOI with a semicolon. Use
      // those only to corroborate a separately verified image date.
      const paired=hasImage&&
        /^(.+?\) \d+:\d+) ; (https?:\/\/\S+)$/iu.exec(line)
      const claim=imprint(lines,i)??(paired?imprint([paired[1],paired[2]],0):undefined)
      if(claim){
        if(ownIdentifiers.size&&(ownIdentifiers.size!==1||!ownIdentifiers.has(claim.doi??''))){
          misaligned=ref
          continue
        }
        if(i<6&&cite.location==='page 1'){
          if(year&&year.year!==claim.year)return disagree(year,{year:claim.year,ref})
          year??={year:claim.year,ref,basis:'imprint'}
        }else{
          if(footer&&footer.year!==claim.year)return disagree(footer,{year:claim.year,ref})
          footer??={year:claim.year,ref}
        }
      }
      // A split running header and footer require a second dated witness.
      if(header){
        const end=/^[\p{L}][\p{L}\p{M} .,'’&:–-]{1,140} \| \(([12]\d{3})\) [1-9]\d{0,4}:[1-9]\d{0,8} 1$/u.exec(line)
        if(end){
          if(footer&&footer.year!==end[1])return disagree(footer,{year:end[1],ref,support:[header.ref]})
          footer={year:end[1],ref,support:[header.ref]}
        }
      }
    }
  }
  if(year&&footer&&year.year!==footer.year)return disagree(year,footer)
  const source=year??footer
  if(source&&hasImage){
    const stamp=publicationStamp(rows,source.year)
    if(!stamp)return {problem:'conflicting',evidence:[source.ref,...rows.filter(r=>r.cite.stamp).map(r=>r.ref)]}
    if(online&&incompatible(stamp,online))return disagree(online,{...stamp,support:[source.ref]})
    return {date:{...stamp,basis:'image',support:[source.ref,...(source.support??[])]}}
  }
  if(online)return {date:online}
  if(year)return {date:year}
  if(misaligned)return {problem:'related',evidence:[misaligned]}
}

// A journal's running issue date and its online release are different
// events. Bind the full issue masthead immediately above the title to
// the same volume, year and first folio beside the online release.
// A date in a DOI, arbitrary reference or adjacent article is insufficient.
function datedIssues(rows:Evidence[],title:string,online:DateSource):DateSource[]{
  const release=rows.find(r=>r.ref===online.ref)
  if(!release||release.cite.section!==1||!/^page 1(?: · \+\d+)?$/u.test(release.cite.location))return []
  const lines=(row:Evidence)=>frontLines(row.cite).map(s=>s.trim().replace(/\s+/gu,' '))
  const metadata=lines(release)
  const fields=metadata.flatMap((s,i)=>{
    const label=publication.exec(s)
    if(!i||!label||!onlineField.test(s))return []
    const date=calendar(label[1]||metadata[i+1]||'')
    if(!date?.day||dateText(date)!==dateText(online))return []
    const record=/^([\p{L}\p{M} .'’&-]{2,100}) ([12]\d{3}); ?([1-9]\d{0,4})(?:\(\d+\))?: ?([1-9]\d{0,6})(?:[–-]\d{1,7})?\.?$/u.exec(metadata[i-1])
    return record?[record]:[]
  })
  if(fields.length!==1)return []
  const [,journal,year,volume,folio]=fields[0]
  const key=(text:string)=>text.toLowerCase().replace(/[ .’'&-]/gu,'')
  const candidates=rows.flatMap(r=>{
    const c=r.cite
    if(c.location!=='page 1'||c.section!==1||c.passage!==1||c.headingMatch||c.name!==release.cite.name)return []
    const cover=lines(r)
    const index=cover.findIndex((_,i)=>headingEnd(cover,i,title)>=0)
    if(index<1||index>5||cover.slice(0,index).some(s=>bibliography.test(s)||citationStart.test(s)||
      noticeHeading.test(s)||noticeTarget.test(s)||originalWork.test(s)&&!journalCategory.test(s)))return []
    const head=/^(?:(?:https?:\/\/)?(?:www\.)?([a-z][a-z0-9-]{1,80})\.[a-z]{2,12}|([\p{L}\p{M} .'’&-]{2,100})) Vol(?:ume)?\.? ([1-9]\d{0,4}) (.{6,28}) ([1-9]\d{0,6})$/iu.exec(cover[index-1])
    if(!head||head[3]!==volume||head[5]!==folio)return []
    const site=key(head[1]??head[2]),name=key(journal)
    if(name.length<3||site!==name&&(!head[1]||site!=='the'+name))return []
    const issue=calendar(head[4])
    return issue?.day&&issue.year===year?[{...issue,ref:r.ref,edition:'print' as const,support:[online.ref]}]:[]
  })
  return candidates
}

function publicationFor(rows:Evidence[],title:string,compareDates:boolean,edition?:Edition):Publication{
  const evidence=published(rows,title,compareDates||!!edition)
  if(!edition)return evidence
  const date=evidence.editions?.[edition]??evidence.date
  if(!date)return evidence
  if(date.edition===edition||edition==='online'&&(date.basis==='online'||date.basis==='image'))return {date}
  return {problem:'edition',evidence:[date.ref]}
}

function published(rows:Evidence[],title:string,compareDates:boolean):Publication{
  if(rows.some(row=>row.cite.incompleteMetadata))return {problem:'missing'}
  // A supplemental citation must never hide a second publication field.
  for(const {cite,ref} of rows)if(citationFooter(cite)&&
    cite.text.split('\n').some(s=>publication.test(s.trim())||noticeHeading.test(s.trim())||bibliography.test(s.trim())))
    return {problem:'unreadable',evidence:[ref]}
  // A recognized passage is useful for finding a page. Its transcription
  // alone cannot certify a publication date, even when the label parses.
  if(rows.some(row=>row.cite.ocr))return {problem:'ocr'}
  let found:(DateSource&{scoped:boolean})|undefined
  let print:DateSource|undefined
  const dates:(Calendar&{ref:string,scoped:boolean,history:ReturnType<typeof editorialHistory>})[]=[]
  let posted:string|undefined,related:string|undefined
  const excerpts=rows.map(row=>({row,lines:frontLines(row.cite)
    .map(s=>s.replace(/[\u200e\u200f]/gu,'').replace(/\s+/gu,' ').trim())}))
  // A subordinate heading such as “Notice of republication” can occur
  // inside a correction. The actual title controls the subject.
  let headingNotice:string|undefined,category:string|undefined
  for(const {row,lines} of excerpts)for(const [i,s] of lines.entries()){
    const marker=noticeHeading.exec(s)?.[0]
    if(!marker)continue
    if(headingEnd(lines,i,title)>=0||row.cite.headingMatch&&verifiedHeading(row.cite,title))headingNotice=noticeType(marker)
    else if(marker===s)category??=noticeType(marker)
  }
  const notice=headingNotice??category
  const ownIdentifiers=notice?new Set<string>():articleIdentifiers(rows,title)
  const exhibits=exhibitLines(rows,title)
  const direct=excerpts.some(({row,lines})=>row.cite.headingMatch?verifiedHeading(row.cite,title):
    lines.some((_,i)=>headingEnd(lines,i,title)>=0))
  for(const {row,lines} of excerpts){
    if(row.cite.headingMatch)continue
    // Do not carry scope from one clipped excerpt into another. A notice
    // needs its own label, an adjacent heading or a full self-citation.
    let foreign=false,inExhibit=false,citation=-1,headingAt=-1
    const physical=frontLineKeys(row.cite)
    for(const [index,raw] of lines.entries()){
      const end=headingEnd(lines,index,title)
      if(end>=0&&!foreign&&citation<0&&!(notice&&noticeTarget.test(raw)))headingAt=end
      else if(bibliography.test(raw)){related=row.ref;break}
      else if(exhibitHeading.test(raw)||exhibits.has(physical[index])){inExhibit=true;foreign=true;citation=-1}
      else if(citationStart.test(raw)){citation=index;foreign=inExhibit}
      else if(noticeTarget.test(raw)||originalWork.test(raw)){
        // “Original article” is also a journal category above a title.
        if(!notice&&journalCategory.test(raw)&&headingAt<0&&
          lines.some((_,i)=>i>index&&headingEnd(lines,i,title)>=0))continue
        foreign=true
        citation=-1
      }
      const header=index===0&&row.cite.location==='page 1'?headerDate(lines,title,!!notice):undefined
      const line=header??(notice?noticePublication(raw):raw)
      // Publisher attribution alone makes no statement about the date.
      const partner=/^published in partnership with ([\p{L}\p{M} .&'’-]{2,100})$/iu.exec(line)
      if(partner&&!/\b(?:published|publication|date|online|year)\b/iu.test(partner[1]))continue
      if(/^published by [\p{L}\p{M} .&'’-]{2,100}$/iu.test(line))continue
      if(/^published by [\p{L}\p{M} .&'’-]{2,100} © (?:the )?author(?:s|\(s\))? [12]\d{3}\.?$/iu.test(line)&&
        !/\b(?:published|publication)\b/iu.test(line.slice(10)))continue
      if(/^(?:posted date|date posted|תאריך העלאה)\s*[:：]/iu.test(line))posted=row.ref
      // Treat columns as one metadata row only if every neighboring field
      // is explicitly labeled. A prose passage may contain the same words.
      // A slash on its own can separate metadata fields or begin a
      // wrapped row. Preserve slashes in numerical dates and identifiers.
      // A neighboring label without a separator must have its own colon.
      // Every preceding date still passes the full calendar parser below.
      const body=line.replace(trailingDoi,'')
      const fields=body.replace(/^\/ /u,'').split(/\s*[|•·;]\s*| \/ |(?<=[12]\d{3})\. (?=\p{L})|(?<=\d) (?=(?:\p{L}+ ){0,3}\p{L}+[:：])/u)
      fields[fields.length-1]+=line.slice(body.length)
      if(!fields.some(field=>publication.test(field)))continue
      const prior=lines[index-1]??(row.cite.location.includes(' · +')?unbreak(row.cite.text).split(/\r?\n/u,1)[0]:'')
      // A neighboring editorial field may wrap immediately before its year.
      // Require its entire label and calendar date. In a clipped preceding
      // line a separator must prove where that field began. No publication
      // date is ever assembled across the cut.
      if(fields.length>1&&/^[12]\d{3}$/u.test(fields[0])){
        const columns=prior.trim().split(/\s*[|•·;]\s*| \/ /u)
        const start=columns.at(-1)??''
        if((index>0||columns.length>1)&&editorialDate.test(start)&&!columns.some(c=>publication.test(c)))
          fields[0]=start+' '+fields[0]
      }
      // An explicit article date on a correction page belongs to the
      // article, even when the row directly follows the notice heading.
      if(notice&&fields.some(field=>/^(?:article (?:first )?published\b|המאמר פורס[םמ])/iu.test(field))){
        related=row.ref
        continue
      }
      if(line!==raw&&!inExhibit){
        const subject=noticeType(raw)
        if(subject&&subject!==notice){related=row.ref;continue}
        foreign=false
        citation=-1
      }
      const selfCitation=citation>=0&&canonical(lines.slice(citation,index).join(' ')).includes(title)
      if(foreign||citation>=0&&!selfCitation){
        related=row.ref
        continue
      }
      // Unscoped labels can contradict a claim, but cannot establish one.
      const scoped=direct&&(!notice||line!==raw||selfCitation||headingAt>=0&&index===headingAt+1)||
        publicationCitation(lines,index,title,row.cite.location)
      if(!scoped)related=row.ref
      if(fields.length>1&&!fields.every(field=>publication.test(field)||doiColumn.test(field)||
        calendar(editorialDate.exec(field)?.[1]??''))){
        if(publication.test(fields[0])||editorialDate.test(fields[0]))return {problem:'unreadable',evidence:[row.ref]}
        continue
      }
      if(fields.length===1&&proseContinuation(prior,line))continue
      const attached=new Set(fields.map(identifierKey).filter((id):id is string=>id!==undefined))
      if(header){
        const key=identifierKey(lines[1]??'')
        if(key)attached.add(key)
      }
      if(attached.size>1||attached.size&&ownIdentifiers.size&&
        (ownIdentifiers.size!==1||!ownIdentifiers.has([...attached][0]))){
        related=row.ref
        continue
      }
      const history=editorialHistory(lines,index,fields)
      for(const field of fields){
        let date=publication.exec(field)?.[1]
        if(date===undefined)continue
        // A standalone label may wrap to the next complete line. A bare
        // year alone requires a colon. Never bridge excerpts or blank lines.
        if(!date&&fields.length===1){
          const next=lines[index+1]??''
          if(/[:：]$/u.test(field)||!/^\d{4}\.?$/u.test(next))date=next
        }
        if(/^[א-ת]/u.test(field))date=date.replace(/^ב[־-]?(?=\d)/u,'')
        const value=calendar(date)
        if(!value)return {problem:'unreadable',evidence:[row.ref]}
        if(scoped&&reversedHistory(history,value))return {problem:'history',evidence:[row.ref]}
        if(printField.test(field)){
          if(!scoped||notice)return {problem:'unreadable',evidence:[row.ref]}
          const issue:DateSource={...value,ref:row.ref,edition:'print'}
          if(print&&incompatible(print,issue))return disagree(print,issue)
          if(!print||dateText(issue).length>dateText(print).length)print=issue
          continue
        }
        const conflict=compareDates?dates.find(d=>incompatible(d,value)):found&&found.year!==value.year?found:undefined
        if(conflict)return disagree(conflict,{...value,ref:row.ref})
        if(compareDates)dates.push({...value,ref:row.ref,scoped,history})
        // Keep the first equally strong witness. A repeated date in a
        // footer must not displace the heading or first metadata block.
        // Continue checking every occurrence for contradictory evidence.
        const online=onlineField.test(field)
        if(!found||scoped&&(!found.scoped||compareDates&&dateText(value).length>dateText(found).length||
          online&&!found.edition&&dateText(value)===dateText(found)))
          found={...value,ref:row.ref,scoped,edition:online?'online':undefined}
      }
    }
  }
  if(!found&&print&&!posted&&!related)found={...print,scoped:true}
  if(found?.scoped){
    let date:DateSource=found
    // Either order of a numeric date is possible. An explicit month
    // for this same work leaves one valid day, after all labels agree.
    const numeric=dates.find(d=>d.scoped&&d.ambiguous)
    if(date.month&&!date.day&&numeric?.ambiguous){
      const [a,b]=numeric.ambiguous
      date={...date,day:date.month===a?b:a,support:[numeric.ref]}
    }
    if(numeric&&!date.day&&!notice&&!related&&!posted){
      const release=rows.find(r=>r.ref===numeric.ref)
      const head=excerpts.find(({lines})=>lines.some((_,i)=>headingEnd(lines,i,title)>=0))
      if(head&&release){
        const proof=citationDay(rows,title,release,head.row,canonical,calendar)
        if(proof&&!dates.some(d=>incompatible(d,proof)))
          date={...proof,support:[numeric.ref]}
      }
    }
    const image=rows.find(r=>r.cite.stamp)
    const late=rows.find(r=>r.cite.editorial)
    const supplemental:DateSource[]=[]
    if(image){
      const stamp=image.cite.stamp?.footer?footerPublication(rows,title,canonical):publicationStamp(rows,date.year)
      if(!stamp||notice)return {problem:'conflicting',evidence:[date.ref,image.ref]}
      supplemental.push({...stamp,basis:'image'})
    }
    if(late){
      const verified=direct&&!notice&&!related&&!posted&&latePublication(rows,title,canonical)
      if(!verified)return {problem:'unreadable',evidence:[date.ref,late.ref]}
      supplemental.push(verified)
    }
    for(const other of supplemental){
      if(incompatible(date,other))return disagree(date,other)
      const conflict=dates.find(d=>incompatible(d,other))
      if(conflict)return disagree(conflict,other)
      if(compareDates&&!date.day)date={...other,support:[date.ref,...(date.support??[]),...(other.support??[])]}
    }
    // A second witness can refine an ambiguous field or a partial date.
    // The more precise result must still satisfy the editorial history
    // attached to every scoped publication label.
    const reversed=dates.find(d=>d.scoped&&reversedHistory(d.history,date))
    if(reversed)return {problem:'history',evidence:[...new Set([reversed.ref,date.ref,...(date.support??[])])]}
    if(date.edition==='online'&&!notice&&direct){
      for(const issue of date.day?datedIssues(rows,title,date):[]){
        if(print&&incompatible(print,issue))return disagree(print,issue)
        if(!print||dateText(issue).length>dateText(print).length)print=print?{...issue,support:[print.ref,...(issue.support??[])]}:issue
      }
      if(print){
        const editions={online:date,print}
        if(date.year!==print.year)return {editions,problem:'differentYears',evidence:[date.ref,print.ref]}
        const month=date.month===print.month?date.month:undefined
        const day=month&&date.day===print.day?date.day:undefined
        if(date.ambiguous||print.ambiguous||month!==date.month||day!==date.day||month!==print.month||day!==print.day)
          return {editions,date:{year:date.year,month,day,ref:date.ref,support:[print.ref]}}
        return {editions,date}
      }
    }
    if(print&&incompatible(date,print))return disagree(date,print)
    return {date}
  }
  if(direct&&headingNotice&&!found&&!posted){
    const own=noticeImprint(rows,title,headingNotice)
    if(own)return own
  }
  if(direct&&!found&&!notice&&!related&&!posted){
    const metadata=articleMetadata(rows,ownIdentifiers,exhibits)
    const late=latePublication(rows,title,canonical)
    if(!late&&rows.some(r=>r.cite.editorial))return {problem:'unreadable',evidence:rows.filter(r=>r.cite.editorial).map(r=>r.ref)}
    if(late&&!metadata?.problem){
      if(metadata?.date&&incompatible(metadata.date,late))return disagree(metadata.date,late)
      const other=metadata?.date
      return {date:other?{...late,support:[...(late.support??[]),other.ref,...(other.support??[])]}:late}
    }
    if(metadata)return metadata
    const footer=footerPublication(rows,title,canonical)
    if(footer)return {date:{...footer,basis:'image'}}
    const year=bibliographicYear(rows,title,canonical,calendar,ownIdentifiers)
    if(year&&'issueEvidence' in year)return {problem:'issue',evidence:year.issueEvidence}
    if(year)return {date:{...year,basis:'imprint'}}
    const scan=rows.find(r=>r.cite.issueHeader)
    if(scan&&!rows.some(r=>r.cite.editorial||r.cite.stamp||r.cite.bibliography)){
      const issue=printedYear(scan.cite)
      if(issue)return {date:{year:issue,ref:scan.ref,basis:'print'}}
    }
  }
  return related?{problem:'related',evidence:[related]}:
    posted?{problem:'posted',evidence:[posted]}:{problem:'missing'}
}

// The renderer creates links for [S#] references and **emphasis**. Never
// accept such controls, or directional overrides, from a source label.
export const inert=(text:string)=>text.replace(/[\p{C}]/gu,' ').replace(/\[(?=[SQ]\d+\])/g,'［').replace(/\*\*/g,'＊＊')
const refs=(...values:string[])=>[...new Set(values)].join(' ')
// A bounded preview can support an exact count while omitting matches from
// a requested list. Recheck old receipts too, before SOUL reuses a success.
export function enumerationComplete(request:DocumentRequest|undefined,d:DataReceipt){
  if(!request?.exhaustive)return true
  const c=d.coverage
  if(!c||d.plan.terms!==request.plan.terms||d.plan.table!=='*'||!Array.isArray(d.citations)||
    d.citations.length>maxDataCitations)return false
  const needles=request.phrases.map(canonical)
  const passages=request.kind==='passages'
  const seen=new Map<string,Set<string>>()
  for(const cite of d.citations){
    if(!cite?.id||typeof cite.text!=='string'||passages&&
      (!Number.isSafeInteger(cite.passage)||cite.passage!<=0))return false
    const key=passages?cite.id+'/'+cite.passage:cite.id
    const hits=seen.get(key)??new Set<string>()
    const text=canonical(cite.text)
    for(const needle of needles)if(text.includes(needle))hits.add(needle)
    seen.set(key,hits)
  }
  return seen.size===(passages?c.matchedPassages:c.matchedDocuments)&&
    [...seen.values()].every(hits=>hits.size===needles.length)
}

export function documentAnswer(request:DocumentRequest,d:DataReceipt,locale:Locale,withheld?:()=>void):string{
  verifyOcr(d)
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en,count=(n:number)=>dataCount(n,locale)
  const c=d.coverage
  if(!c||d.plan.kind!=='search'||d.plan.table!=='*'||d.plan.terms!==request.plan.terms||
    d.plan.comparison!==(request.kind==='overlap'?'overlap':request.kind==='years'?'publication':undefined)&&
      !(request.kind==='years'&&d.plan.comparison===undefined)||
    d.plan.filters.length||d.approximate||String(c.matchedPassages)!==d.matched||String(c.passages)!==d.total||
    c.matchedDocuments>c.documents||c.matchedDocuments>c.matchedPassages)throw Error('data_verification')
  const docs=groupEvidence(d.citations),needles=request.phrases.map(canonical)
  if(c.representedDocuments!==docs.length||docs.length>c.matchedDocuments)throw Error('data_verification')
  if(request.kind==='articleField'){
    if(!request.plan.articleField||d.plan.articleField!==request.plan.articleField||needles.length!==1)throw Error('data_verification')
    const title=verifiedTitle(d)
    const bound=title&&canonical(title.heading.text)===needles[0]&&canonical(title.passage.text).includes(needles[0])
    if(bound&&title){
      const proof=verifiedArticleField(d,title.heading)
      if(proof){
        const label=d.plan.articleField==='firstAuthor'?t('First listed author','המחבר הראשון ברשימת המחברים'):
          t('Publication journal','כתב העת לפרסום')
        return label+' · **'+inert(proof.value)+'** '+refs(...proof.refs.map(i=>'[S'+i+']'))+'\n\n'+
          t('Verified article title','כותרת המאמר המאומתת')+' · '+inert(title.heading.text.trim().replace(/\s+/gu,' '))+
          ' [S'+d.titleProof!.heading+']'
      }
    }
    withheld?.()
    if(!d.complete||d.ocrDocuments)return t('The extracted text is incomplete. The article field could not be verified.',
      'הטקסט שחולץ חלקי. לא ניתן לאמת את פרט המאמר.')
    if(c.matchedDocuments!==1)return c.matchedDocuments?t('The quoted title matches more than one document.',
      'הכותרת המצוטטת תואמת ליותר ממסמך אחד.'):t('No matching title was found in the extracted text.','לא נמצאה כותרת תואמת בטקסט שחולץ.')
    if(!bound)return t('The full article title could not be verified on the first page.',
      'לא ניתן לאמת את כותרת המאמר המלאה בעמוד הראשון.')
    return request.plan.articleField==='firstAuthor'?t('The article was identified, but its first listed author could not be verified.',
      'המאמר זוהה, אך לא ניתן לאמת את המחבר הראשון ברשימת המחברים.'):
      t('The article was identified, but its publication journal could not be verified.',
        'המאמר זוהה, אך לא ניתן לאמת את כתב העת שבו פורסם.')
  }
  if(request.kind==='articleTitle'){
    if(d.plan.articleTitle!==1||needles.length!==1)throw Error('data_verification')
    const proof=verifiedTitle(d)
    if(proof&&canonical(proof.passage.text).includes(needles[0])){
      const {heading,passage}=d.titleProof!
      return t('Full article title','כותרת המאמר המלאה')+' · **'+inert(proof.heading.text.trim().replace(/\s+/gu,' '))+
        '** [S'+heading+']\n\n'+t('The quoted passage was found in this document.','הקטע המצוטט נמצא במסמך זה.')+
        ' [S'+passage+']'
    }
    withheld?.()
    if(!d.complete||d.ocrDocuments)return t('The extracted text does not provide complete coverage. I cannot identify a unique article title.',
      'הטקסט שחולץ אינו מספק כיסוי מלא. אין אפשרות לזהות כותרת מאמר ייחודית.')
    if(c.matchedDocuments!==1)return c.matchedDocuments?t('The passage matches more than one document.',
      'הקטע תואם ליותר ממסמך אחד.'):t('No matching passage was found in the extracted text.','לא נמצא קטע תואם בטקסט שחולץ.')
    return t('The passage matches one document, but its full title could not be verified from the first page.',
      'הקטע תואם למסמך אחד, אך לא ניתן לאמת את כותרתו המלאה מהעמוד הראשון.')
  }
  if(request.kind==='pdfTable'){
    if(!request.pdf)throw Error('data_verification')
    return pdfTableAnswer(request.pdf,d,locale,inert,withheld)
  }
  const parts:string[]=[]
  if(!d.complete)parts.push(t('Partial coverage. Some sources were excluded.','כיסוי חלקי. חלק מהמקורות לא נכללו.'))
  if(d.ocrDocuments)parts.push(ocrNotice(d.ocrDocuments,locale))
  if(request.kind==='overlap'){
    if(!d.overlap||needles.length!==2||d.citations.length>maxDataCitations)throw Error('data_verification')
    const {left,right,both,leftOnly,rightOnly}=d.overlap
    const union=c.matchedDocuments
    if(![left,right,both,leftOnly,rightOnly,...Object.values(c)]
      .every(n=>Number.isSafeInteger(n)&&n>=0)||c.matchedPassages>c.passages||
      !!union!==!!c.matchedPassages||!!union!==!!docs.length||
      left-both!==leftOnly||right-both!==rightOnly||union-left!==rightOnly||union-right!==leftOnly)
      throw Error('data_verification')

    // Each represented document has a witness for each phrase it contains.
    // A bounded selection may omit entire documents. Never extrapolate the
    // totals from that selection or pair passages from different documents.
    const witnesses=docs.map(rows=>needles.map(needle=>rows.find(r=>r.tokens.includes(needle))))
    const shared=witnesses.filter(([a,b])=>a&&b)
    if(docs.some(rows=>rows.some(r=>!needles.some(needle=>r.tokens.includes(needle))))||shared.length>both||
      witnesses.filter(([a,b])=>a&&!b).length>leftOnly||witnesses.filter(([a,b])=>!a&&b).length>rightOnly)
      throw Error('data_verification')
    const mark=(n:number)=>'**'+count(n)+'**'
    const cite=(...evidence:(Evidence|undefined)[])=>{
      const links=refs(...evidence.flatMap(r=>r?[r.ref]:[]))
      return links?' '+links:''
    }
    const difference=Math.abs(left-right)
    parts.push(!union?t('Neither phrase was found in the extracted text.','אף אחד מהביטויים לא נמצא בטקסט שחולץ.'):
      !difference?t('Both phrases appear in the same number of documents.',
      'שני הביטויים מופיעים באותו מספר מסמכים.'):
      (left>right?t('The first phrase appears in more documents.','הביטוי הראשון מופיע ביותר מסמכים.'):
        t('The second phrase appears in more documents.','הביטוי השני מופיע ביותר מסמכים.'))+
      ' '+t('Difference','הפרש')+' · '+mark(difference))
    for(const [i,phrase] of request.phrases.entries()){
      const example=witnesses.find(pair=>pair[i])?.[i]
      parts.push('“'+inert(phrase)+'” · '+mark(i?right:left)+cite(example)+
        t(' · Only this phrase',' · רק ביטוי זה')+' · '+mark(i?rightOnly:leftOnly))
    }
    parts.push(t('Both phrases','שני הביטויים יחד')+' · '+mark(both)+cite(...(shared[0]??[])))
    parts.push(t('At least one phrase','לפחות ביטוי אחד')+' · '+mark(union))
    parts.push(t('Documents in scope','מסמכים שנבחרו')+' · '+count(c.documents)+
      (d.ocrDocuments?t('. Each document is counted once per phrase.','. כל מסמך נספר פעם אחת לכל ביטוי.'):
        t('. Each document is counted once per phrase, using extracted text only.',
          '. כל מסמך נספר פעם אחת לכל ביטוי, לפי הטקסט שחולץ בלבד.')))
    if(docs.length<union)parts.push(t('Documents with saved excerpts','מסמכים עם קטעים שמורים')+
      ' · '+count(docs.length)+' / '+count(union))
    return parts.join('\n\n')
  }
  if(request.kind==='years'){
    // The other title can be common enough to fill the citation budget.
    // A title is independently covered only when every matching document
    // has a full phrase witness. Older receipts only certify the union.
    const {chronology}=request
    const totals=d.phraseDocuments
    if(needles.length!==2||totals!==undefined&&(!Array.isArray(totals)||totals.length!==2||
      ![totals[0],totals[1]].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=c.matchedDocuments)||
      totals[0]<c.matchedDocuments-totals[1]))throw Error('data_verification')
    const bindings=needles.map<TitleBinding>((title,index)=>{
      const candidates=titleCandidates(docs,title,totals?.[index],c.matchedDocuments)
      if(!candidates)return {reason:t('The excerpts do not cover every matching document. Select a smaller set of files containing the two works.',
        'הקטעים השמורים אינם מכסים את כל המסמכים התואמים. בחרו קבוצה קטנה יותר של קבצים ובה שני הפרסומים.')}
      const {witnesses,hits,choices}=candidates
      if(!witnesses.length)return {reason:t('Check the exact title and spelling.','כדאי לבדוק את הכותרת המלאה ואת האיות.')}
      if(!hits.length)return {reason:t('The excerpts lack a complete heading from either of the first two pages. Check the full title, including any subtitle.',
        'הביטוי נמצא, אך לא נמצאה כותרת מלאה בקטעים משני העמודים הראשונים. בדקו את הכותרת המלאה, כולל כותרת המשנה.')}
      const selected=request.selections?.find(s=>s.index===index)
      const resolved=selected?hits.find(({match})=>selected.version===d.version&&choices?.includes(match)&&
        sameHeading(selected.heading,match.cite)):hits.length===1?hits[0]:undefined
      if(!resolved)return {choices,reason:selected?t('I couldn’t verify the selected heading again.','לא הצלחתי לאמת שוב את הכותרת שנבחרה.'):
        t('Several documents have that heading.','הכותרת מופיעה בכמה מסמכים.')}
      const {doc,match}=resolved
      return {id:match.cite.id,ref:match.ref,...publicationFor(doc,title,!!chronology,request.edition)}
    })
    const [a,b]=bindings
    const conflict=!!a.id&&a.id===b.id
    if(request.invalidSelection)parts.push(t('That reference doesn’t identify one of the matching title pages.',
      'ההפניה הזו אינה מזהה אחד מעמודי הכותרת התואמים.'))
    for(const [i,binding] of bindings.entries()){
      const label='“'+inert(request.phrases[i])+'” · '
      if(!binding.ref||conflict){
        parts.push(label+t('I couldn’t identify a unique title page. ','לא הצלחתי לזהות עמוד כותרת יחיד. ')+
          (binding.reason??t('Both headings point to the same document.','שתי הכותרות מפנות לאותו מסמך.')+' '+binding.ref))
        if(binding.choices?.length&&totals&&d.complete){
          for(const {cite,ref} of binding.choices)parts.push(inert(cite.name)+' · '+sourceLocation(cite.location,locale)+' '+ref)
          const example=binding.choices[0].ref
          parts.push(t('Which file should I use? Reply with its reference, for example “Use '+example+'”.',
            'באיזה קובץ להשתמש? אפשר לענות עם ההפניה שלו, למשל ״השתמש ב־'+example+'״.'))
        }
      }
      else if(!binding.date){
        const detail=binding.problem==='differentYears'?t('Online and print editions have different years.',
          'למהדורה המקוונת ולגיליון המודפס שנות פרסום שונות.'):
          binding.problem==='edition'?t('I need a publication date labeled for the requested edition.',
            'נדרש תאריך פרסום שמציין במפורש את המהדורה המבוקשת.'):
          binding.problem==='ocr'?t('Check the title and publication date on the original scan.',
          'בדקו את הכותרת ואת תאריך הפרסום בסריקה המקורית.'):
          binding.problem==='related'?t('The date may refer to a different work. A publication date for this document is needed.',
            'ייתכן שהתאריך מתייחס לפרסום אחר. נדרש תאריך פרסום שמיוחס במפורש למסמך הזה.'):
          binding.problem==='conflicting'?t('The publication dates disagree.','תאריכי הפרסום סותרים זה את זה.'):
          binding.problem==='posted'?t('The excerpt gives a posting date. A publication date is still needed.',
            'הקטע מציין תאריך העלאה. נדרש תאריך פרסום מפורש.'):
          binding.problem==='issue'?t('The journal issue is from a later year than acceptance. I need the first online publication date to tell which year applies.',
            'הגיליון יצא בשנה מאוחרת משנת הקבלה לפרסום. כדי לקבוע את שנת הפרסום נדרש תאריך הפרסום הראשון באינטרנט.'):
          binding.problem==='history'?t('The printed publication date conflicts with its editorial history.',
            'תאריך הפרסום המודפס אינו תואם את רצף תאריכי הטיפול במאמר.'):
          binding.problem==='unreadable'?t('I couldn’t verify the date in the publication field. Please provide a copy with a legible date.',
            'לא הצלחתי לאמת את התאריך בשדה הפרסום. נדרש עותק עם תאריך קריא.'):
            t('The title-page excerpts lack a labeled publication date. Please provide a copy with a publication date for this work.',
              'בקטעים מעמודי הכותרת חסר תאריך פרסום מפורש. נדרש עותק שמציין את תאריך הפרסום של העבודה הזו.')
        parts.push(label+(chronology?t('No unambiguous publication date in the evidence. ','אין במקורות תאריך פרסום חד־משמעי. '):
          t('No unambiguous publication year in the evidence. ','אין במקורות שנת פרסום חד־משמעית. '))+
          detail+' '+refs(binding.ref,...(binding.evidence??[])))
        if(binding.problem==='conflicting'){
          if(binding.disagreement)parts.push(binding.disagreement.map(date=>{
            const value=date.ambiguous?[...date.ambiguous,date.year].join('/'):dateText(date)
            return value+' '+refs(date.ref,...(date.support??[]))
          }).join(t(' versus ',' לעומת ')))
          parts.push(t('Please provide the publisher’s dated record for this edition.',
            'נדרש רישום של המו״ל שמציין את תאריך הפרסום של המהדורה הזו.'))
        }
      }else{
        const {date}=binding
        parts.push(label+'**'+(chronology?dateText(date):date.year)+'** '+refs(binding.ref,date.ref,...(date.support??[])))
        if(date.basis){
          const basis=date.basis==='imprint'?t('Bibliographic year only','שנה ביבליוגרפית בלבד'):
            date.basis==='print'?t('Printed issue year (scanned header)','שנת הגיליון המודפס (כותרת סרוקה)'):
            date.basis==='image'?t('Online release date (image)','תאריך פרסום מקוון (תמונה)'):
              t('Online release date','תאריך פרסום מקוון')
          parts.push(basis+' · “'+inert(request.phrases[i])+'” '+date.ref)
        }
      }
      if(!conflict&&!request.edition&&binding.editions){
        const {online,print}=binding.editions
        if(incompatible(online,print)){
          parts.push(t('Published online','פרסום מקוון')+' · '+dateText(online)+' '+online.ref)
          parts.push(t('Journal issue','גיליון כתב העת')+' · '+dateText(print)+' '+print.ref)
        }
      }
    }
    if(!a?.date||!b?.date||conflict||request.invalidSelection||!d.complete){
      withheld?.()
      if(chronology)parts.unshift(t('There isn’t enough evidence to compare the publication dates.',
        'אין די מידע להשוואה בין תאריכי הפרסום.'))
    }
    else if(chronology){
      const order=dateOrder(a.date,b.date)
      const gap=t('Difference in publication years','הפרש בשנות הפרסום')+
        ' · **'+Math.abs(Number(b.date.year)-Number(a.date.year))+'**'
      if(chronology==='range'&&(!a.date.day||!b.date.day)){
        const [first,last]=publicationWindow(a.date),[start,end]=publicationWindow(b.date)
        const low=Math.max(0,first-end,start-last),high=Math.max(last-start,end-first)
        parts.unshift(t('Possible gap in calendar days','טווח ההפרש האפשרי בימים')+' · **'+low+'–'+high+'**. '+
          t('These bounds use the precision of the dates shown below.',
            'הטווח מבוסס על רמת הדיוק של התאריכים המוצגים להלן.'))
      }else if(chronology==='days'||chronology==='range'){
        if(!a.date.day||!b.date.day){
          withheld?.()
          parts.unshift(t('I need both full publication dates to calculate the number of days.',
            'לחישוב מספר הימים נדרשים שני תאריכי הפרסום המלאים.'))
          parts.push(t('For a range based on the available dates, ask “What is the possible range in days?”',
            'כדי לחשב טווח לפי התאריכים הזמינים, אפשר לשאול ״מה טווח הימים האפשרי?״'))
        }else{
          const day=(date:Calendar)=>Date.UTC(Number(date.year),date.month!-1,date.day!)/86400000
          parts.unshift(t('Days between publication dates','ימים בין תאריכי הפרסום')+
            ' · **'+Math.abs(day(a.date)-day(b.date))+'**')
        }
      }
      else if(chronology==='gap')parts.unshift(gap)
      else if(order===undefined){
        withheld?.()
        parts.unshift(t('Both dates fall in the same year. I need more precise dates to establish the order.',
          'שני התאריכים באותה שנה. נדרשים תאריכים מדויקים יותר כדי לקבוע את סדר הפרסום.'))
      }else{
        const later=chronology==='later'||chronology==='after'
        const winner=(order>0)===later?0:1
        const decision=chronology==='before'||chronology==='after'?
          order&&winner===0?t('Yes. ','כן. '):t('No. ','לא. '):''
        const conclusion=!order?t('Both were published on the same date.','שני המסמכים פורסמו באותו תאריך.'):
          (later?t('Published later','פורסם מאוחר יותר'):t('Published earlier','פורסם קודם'))+
          ' · “'+inert(request.phrases[winner])+'”.'
        parts.unshift(decision+conclusion+' '+gap)
      }
    }
    else{
      const difference=Number(b.date.year)-Number(a.date.year)
      parts.unshift(!difference?t('Both were published in the same year.','שני המסמכים פורסמו באותה שנה.'):
        (difference>0?t('The first appeared earlier.','הראשון פורסם קודם.'):t('The second appeared earlier.','השני פורסם קודם.'))+
        ' '+t('Difference in publication years','הפרש בשנות הפרסום')+' · **'+Math.abs(difference)+'**')
    }
    return parts.join('\n\n')
  }
  const hits=docs.flatMap(rows=>{
    const witnesses=needles.map(needle=>rows.find(r=>r.tokens.includes(needle)))
    if(witnesses.some(w=>!w))return []
    return [witnesses as Evidence[]]
  })
  const passages=request.kind==='passages'
  const rows=passages?docs.flat().filter(r=>r.tokens.includes(needles[0])).map(r=>[r]):hits
  const total=passages?c.matchedPassages:c.matchedDocuments
  const verified=rows.length>0&&(passages?rows.length===d.citations.length:hits.length===docs.length)
  if(!enumerationComplete(request,d))parts.push(t(
    'This list is incomplete. Only matches supported by the available excerpts are shown.',
    'הרשימה חלקית. מוצגות רק התאמות שאומתו בקטעים הזמינים.'))
  if(total&&!verified)withheld?.()
  if(!total)parts.push(t('No matches in the extracted text.','לא נמצאו התאמות בטקסט שחולץ.'))
  else{
    const label=passages?t('Matching passages','קטעים תואמים'):request.kind==='both'?
      t('Documents containing both phrases','מסמכים המכילים את שני הביטויים'):t('Matching documents','מסמכים תואמים')
    if(rows.length)parts.push(label+' · **'+count(verified?total:rows.length)+'**')
    else parts.push(t('The index reported matches, but the excerpts were insufficient to confirm them.',
      'האינדקס מצא התאמות, אך הקטעים שנשמרו לא הספיקו לאימותן.'))
    if(!verified&&rows.length)parts.push(t('Only matches confirmed in the saved excerpts are counted.','נספרו רק התאמות שאומתו בקטעים שנשמרו.'))
    if(rows.length<total&&verified)parts.push(t('Showing evidence for','מוצגות אסמכתאות עבור')+' '+count(rows.length)+' / '+count(total))
    for(const match of rows){
      const {cite}=match[0]
      const place=passages?' · '+inert(sourceLocation(cite.location,locale)):''
      parts.push(inert(cite.name)+place+' '+refs(...match.map(r=>r.ref)))
    }
  }
  parts.push(t('Documents in scope','מסמכים שנבחרו')+' · '+count(c.documents))
  return parts.join('\n\n')
}
