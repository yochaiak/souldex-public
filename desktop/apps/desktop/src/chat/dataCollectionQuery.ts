import {dataCount,ocrNotice} from './dataDisplay'
import {documentWords,inert,literalRequest} from './dataDocumentRequest'
import {fileQuestion,fileAnswer,fileContext,followFileQuestion,type FileQuestion} from './dataFileQuestion'
import type {DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'

type Selection={mode:'all'|'any'|'none'|'exact'|'minimum'|'maximum'|'distribution'|'most'|'fewest'|'alone'|'shared',n:number}
export type CollectionQuery={plan:DataPlan,phrases?:string[],selection?:Selection,files?:FileQuestion}
const base=(kind:DataPlan['kind']):DataPlan=>({kind,table:'*',join:'',left:'',right:'',terms:'',
  filters:[],group:[],metrics:[],sort:'',descending:false,limit:0,format:'none',explain:false})
const filePlan=():DataPlan=>({...base('overview'),inventory:'files'})
const normal=(s:string)=>s.trim().toLowerCase().replace(/\s+/gu,' ').replace(/^(?:please |בבקשה )/u,'').replace(/\s*[.!?؟]$/u,'')
export function documentCount(refs:DatasetRef[]){
  return refs.reduce((sum,r)=>sum+Object.entries(r.formats??{}).reduce((v,[k,c])=>
    v+(/^(txt|md|markdown|log|html?|pdf|docx|pptx|eml)$/.test(k)?c:0),0),0)
}
export function onlyPdfs(refs:DatasetRef[]){
  return refs.length>0&&refs.every(r=>r.files>0&&r.formats?.pdf===r.files&&
    Object.entries(r.formats).every(([kind,n])=>kind==='pdf'||n===0))
}
// An index of extracted text cannot certify coverage of spreadsheets or
// database rows. Keep this distinction in the receipt used for learning.
export function applyDocumentScope(ask:string,d:DataReceipt,refs:DatasetRef[]){
  const pattern=literalRequest(ask)?.pattern
  if(pattern&&/(?:\bfiles?\b|קבצים)/u.test(pattern)&&
    documentCount(refs)<refs.reduce((n,r)=>n+r.files,0)){
    d.complete=false
    d.warnings.push('Only document files were searched. Table contents were excluded.')
  }
}
const inventory=/^(?:how many files (?:are (?:there|attached|selected|in (?:this|the) (?:folder|collection))|did i (?:select|attach))|(?:what|which) (?:file types|formats) (?:are (?:there|attached|present|in (?:this|the) (?:folder|collection))|did i (?:attach|select))|(?:show|give) (?:me )?(?:a |the )?(?:file inventory|file counts by (?:type|format))|(?:what is the (?:total )?size of|how (?:big|large) (?:are|is)) (?:the attached files|these files|this folder|this collection)|כמה קבצים (?:יש(?: כאן| בתיקייה(?: הזאת)?| באוסף)?|צירפתי|נבחרו)|(?:אילו|איזה) (?:סוגי קבצים|פורמטים) (?:יש(?: כאן| בתיקייה)?|צירפתי)|מה (?:הגודל|הנפח)(?: הכולל)? של (?:הקבצים(?: המצורפים)?|התיקייה|האוסף)|(?:הצג|הציגי|הציגו) (?:לי )?(?:את )?מספר הקבצים לפי (?:סוג|פורמט))$/u
const documentStats=/^(?:(?:how many|count) (?:searchable documents|indexed passages|indexed documents)(?: (?:are there|in (?:this|the) (?:folder|collection)))?|how many documents (?:are searchable|(?:were|are) indexed|(?:needed|required) ocr)|(?:show|give) (?:me )?(?:the )?(?:document index (?:overview|statistics)|indexing coverage)|כמה (?:מסמכים (?:נכללו באינדקס|זמינים לחיפוש|עברו זיהוי תווים)|קטעים (?:יש באינדקס|נוספו לאינדקס))|(?:הצג|הציגי) (?:לי )?(?:את )?נתוני האינדקס)$/u
const count=/^(?:how many|count(?: the)?|what number of) (?:documents|papers|reports|articles|files) (?:that )?(?:contain|mention|include) (.+)$|^(?:בכמה (?:מסמכים|קבצים|מאמרים|דוחות) (?:מופיעים|מופיע|מוזכרים|מוזכר)|כמה (?:מסמכים|קבצים|מאמרים|דוחות) (?:מכילים|מזכירים|כוללים)) (?:את )?(.+)$/u
const distribution=/^(?:show (?:me )?(?:the )?distribution of (?:documents|articles|files) by (?:number of )?(?:distinct )?phrases(?: matched)?|הצג(?:י|ו)? (?:את )?התפלגות המסמכים לפי מספר הביטויים)\s*:?\s*$/u

function selection(text:string,length:number):Selection|undefined{
  const value=text.trim().replace(/(?: (?:of (?:these|the|those)(?: (?:terms|phrases|words))?|of them|of|מה(?:מילים|ביטויים)|מהם|מתוכם))?\s*:?$/u,'').trim()
  if(/^(?:all|all (?:phrases|terms)|כל|כל הביטויים|כולם)$/u.test(value)||length===2&&/^(?:both|שני הביטויים|שניהם)$/u.test(value))
    return {mode:'all',n:length}
  if(/^(?:any|any one|לפחות אחד|אחד לפחות)$/u.test(value))return {mode:'any',n:1}
  if(/^(?:none|אף אחד)$/u.test(value)||length===2&&/^(?:neither|אף אחד משניהם)$/u.test(value))return {mode:'none',n:0}
  const m=/^(at least|at most|exactly|לפחות|לכל היותר|בדיוק) (\d+|one|two|three|four|אחד|שניים|שלושה|ארבעה)$/u.exec(value)
  if(!m)return
  const numbers=['one','two','three','four','אחד','שניים','שלושה','ארבעה']
  const n=/^\d+$/.test(m[2])?Number(m[2]):numbers.indexOf(m[2])%4+1
  if(!Number.isSafeInteger(n)||n>length)return
  return {mode:/^(at least|לפחות)$/u.test(m[1])?'minimum':/^(at most|לכל היותר)$/u.test(m[1])?'maximum':'exact',n}
}

function request(phrases:string[],rule:Selection):CollectionQuery|undefined{
  const terms=phrases.map(p=>'"'+p+'"').join(' OR ')
  if(terms.length>4096||phrases.reduce((n,p)=>n+documentWords(p).length,0)>64)return
  return {plan:{...base('search'),comparison:'frequency',terms},phrases,selection:rule}
}

function followUp(text:string,prior:DataReceipt|undefined,literal:ReturnType<typeof literalRequest>){
  if(!prior?.complete||prior.fallback||!prior.verification?.operations||prior.plan?.comparison!=='frequency'||!prior.frequency)return
  const previous=literalRequest(prior.plan.terms)
  if(!previous||previous.phrases.length!==prior.frequency.counts.length)return
  const terms=previous.phrases
  let rule:Selection|undefined
  if(literal){
    // A quoted follow-up must refer to exactly one member of this set.
    const m=/^(?:how many (?:documents|files) (?:mention|contain) @ (but none of the others|and at least one other phrase)|כמה (?:מסמכים|קבצים) (?:מכילים|מזכירים) (?:את )?@ (בלי שאר הביטויים|ולפחות ביטוי אחד נוסף))$/u.exec(literal.pattern)
    if(!m||terms.length<2||literal.phrases.length!==1)return
    const key=documentWords(literal.phrases[0]).join(' ')
    const i=terms.findIndex(t=>documentWords(t).join(' ')===key)
    if(i<0)return
    rule={mode:/^(?:but |בלי )/u.test(m[1]??m[2])?'alone':'shared',n:i}
  }else{
    const rank=/^(?:which (?:phrase|term) (?:appears|occurs) in (?:the )?(most|fewest) documents|איזה ביטוי מופיע (בהכי הרבה|בהכי מעט) מסמכים)$/u.exec(text)
    if(rank&&terms.length>1)rule={mode:/^(?:most|בהכי הרבה)$/u.test(rank[1]??rank[2])?'most':'fewest',n:0}
    else{
      const follow=/^(?:and (?:how many (?:mention |contain )?)?|what about |ומה (?:לגבי |עם )|וכמה (?:מכילים |מזכירים )?)(.+)$/u.exec(text)
      if(follow)rule=selection(follow[1],terms.length)
    }
  }
  const next=rule&&request(terms,rule)
  return next?.plan.terms===prior.plan.terms?next:undefined
}

// Match a complete question. Reject extra scope, comparisons, dates,
// mixed conjunctions and instructions before choosing a direct scan.
// Set pdfs only when every source is a PDF. The count covers all documents,
// so with other formats present the word PDF asks for something narrower.
export function collectionQuery(ask:string,hasDocuments:boolean,prior?:DataReceipt,pdfs=false):CollectionQuery|undefined{
  if(!ask||ask.length>5000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(ask))return
  const text=normal(ask)
  const files=fileQuestion(text)??(prior?.fileQuestion?followFileQuestion(text,prior,filePlan()):undefined)
  if(files)return {plan:filePlan(),files}
  if(inventory.test(text))return {plan:filePlan()}
  if(!hasDocuments)return
  if(documentStats.test(text))return {plan:{...base('overview'),inventory:'documents'}}
  const literal=literalRequest(ask)
  if(literal&&pdfs)literal.pattern=literal.pattern.replace(/\bpdf(?:s| files| documents)\b/u,'documents')
    .replace(/(?:קובצי|קבצי|מסמכי)[ ־-]pdf(?!\S)/u,'מסמכים')
  const previous=followUp(text,prior,literal)
  if(previous||!literal)return previous
  const {phrases,pattern}=literal
  const m=count.exec(pattern)
  const body=m?.[1]??m?.[2]??pattern
  const start=body.indexOf('@')
  if(start<0)return
  const lead=body.slice(0,start).trim()
  const list=body.slice(start)
  if(!/^@(?:(?:,\s*|,? (?:and |or |ו[־-]? ?|או ))@)*$/u.test(list))return
  if(!m)return distribution.test(lead)?request(phrases,{mode:'distribution',n:0}):undefined
  const or=/ (?:or|או) /u.test(list),and=/ (?:and |ו)/u.test(list)
  if(or&&and)return
  if(!lead){
    if(phrases.length>1&&!or&&!and)return
    return request(phrases,or?{mode:'any',n:1}:{mode:'all',n:phrases.length})
  }
  const rule=selection(lead,phrases.length)
  if(!rule||rule.mode==='all'&&or)return
  return request(phrases,rule)
}

export function inventoryAnswer(d:DataReceipt,locale:Locale){
  const t=(en:string,he:string)=>locale==='he'?he:en,n=(v:number)=>dataCount(v,locale)
  const stat=d.documentStats
  if(!stat)return ''
  return [t('Searchable documents','מסמכים זמינים לחיפוש')+' · **'+n(stat.readable)+' / '+n(stat.files)+'**',
    t('Indexed passages','קטעים באינדקס')+' · **'+n(stat.passages)+'**',
    t('Extracted sections','חלקים שחולצו')+' · '+n(stat.sections),
    t('Documents without readable text','מסמכים ללא טקסט קריא')+' · '+n(stat.excluded),
    ocrNotice(stat.ocr,locale)||t('Documents read with OCR · 0','מסמכים שעברו זיהוי תווים · 0'),
    d.limited?t('The totals include all indexed documents. The table shows a selection.',
      'הסכומים כוללים את כל המסמכים באינדקס. הטבלה מציגה חלק מהם.'):''].filter(Boolean).join('\n\n')
}

export function pdfFrequencyScope(refs:DatasetRef[],locale:Locale,ocrDocuments=0){
  const pdfs=refs.reduce((n,r)=>n+(r.formats?.pdf??0),0)
  if(pdfs<=ocrDocuments)return ''
  return locale==='he'?
    'בקובצי PDF עם טקסט שניתן לסמן, הספירה כוללת את שכבת הטקסט בלבד. בקובצי PDF שמכילים תמונות בלבד, נספר טקסט שחולץ בזיהוי תווים.':
    'For PDFs with selectable text, the count covers the text layer only. For image-only PDFs, it covers text recovered by OCR.'
}

export const phraseRule=(locale:Locale)=>locale==='he'?
  'כל ביטוי נספר פעם אחת בכל מסמך. המילים שלו צריכות להופיע ברצף בקטע שחולץ.':
  'Each phrase counts once per document. Its words must appear together in an extracted passage.'

// A list of counts states the shared scope and phrase rule once for all.
export function collectionAnswer(input:CollectionQuery,d:DataReceipt,refs:DatasetRef[],locale:Locale,listed=false){
  const t=(en:string,he:string)=>locale==='he'?he:en,n=(v:number)=>dataCount(v,locale)
  const lines:string[]=[]
  const requireMatch=(value:unknown)=>{if(!value)throw Error('data_verification')}
  if(!d.complete)lines.push(t('Partial coverage. Some entries were excluded.','כיסוי חלקי. חלק מהפריטים לא נכללו.'))
  requireMatch(!d.approximate&&(!refs.some(r=>r.skipped)||!d.complete))
  if(input.plan.inventory==='files'){
    delete d.fileQuestion
    const answer=fileAnswer(input.files,d,refs,locale)
    const context=fileContext(input.files,d)
    if(context)d.fileQuestion=context
    return [...lines,...answer].join('\n\n')
  }
  const documents=documentCount(refs)
  if(documents<refs.reduce((a,r)=>a+r.files,0))lines.push(t(
    'Only document files are included. Tables are outside this text index.',
    'הספירה כוללת קובצי מסמכים בלבד. טבלאות אינן נכללות באינדקס הטקסט.'))
  if(input.plan.inventory==='documents'){
    requireMatch(d.documentStats&&d.documentStats.files===documents)
    return [...lines,inventoryAnswer(d,locale)].join('\n\n')
  }
  const f=d.frequency!,rule=input.selection!,phrases=input.phrases!
  requireMatch(f&&f.counts.length===phrases.length&&d.coverage?.documents===documents&&input.plan.terms===d.plan.terms)
  if(!listed){
    const scope=pdfFrequencyScope(refs,locale,d.ocrDocuments)
    if(scope)lines.push(scope)
  }
  const fraction=(result:number)=>' · **'+n(result)+' / '+n(f.readable)+'** '+t('documents','מסמכים')
  if(rule.mode==='most'||rule.mode==='fewest'){
    const most=rule.mode==='most'
    const result=most?Math.max(...f.counts):Math.min(...f.counts)
    const names=phrases.filter((_,i)=>f.counts[i]===result).map(p=>'“'+inert(p)+'”').join(', ')
    lines.push((most?t('Most documents','הכי הרבה מסמכים'):t('Fewest documents','הכי מעט מסמכים'))+' · '+names+fraction(result))
  }else if(rule.mode==='alone'||rule.mode==='shared'){
    const alone=f.byMatches[rule.n][0]
    const label=rule.mode==='alone'?t('Without the other phrases','בלי שאר הביטויים'):
      t('With at least one other phrase','עם ביטוי נוסף אחד לפחות')
    lines.push('“'+inert(phrases[rule.n])+'” · '+label+fraction(rule.mode==='alone'?alone:f.counts[rule.n]-alone))
  }else if(rule.mode!=='distribution'){
    const histogram=d.rows.map(r=>Number(r[1]))
    const result=histogram.reduce((total,v,i)=>total+((rule.mode==='any'||rule.mode==='minimum')?
      i>=rule.n?v:0:rule.mode==='maximum'?i<=rule.n?v:0:i===rule.n?v:0),0)
    const description=rule.mode==='none'?t('None of the phrases','אף ביטוי'):
      rule.mode==='all'?(phrases.length===1?t('Matching documents','מסמכים תואמים'):t('All phrases','כל הביטויים')):
      rule.mode==='any'?t('At least one phrase','לפחות ביטוי אחד'):
      (rule.mode==='minimum'?t('At least','לפחות'):rule.mode==='maximum'?t('At most','לכל היותר'):t('Exactly','בדיוק'))+' '+n(rule.n)
    lines.push(description+fraction(result))
  }
  if(d.ocrDocuments)lines.push(ocrNotice(d.ocrDocuments,locale))
  for(const [i,phrase] of phrases.entries()){
    const ref=f.refs[i]
    const canonical=(s:string)=>' '+documentWords(s).join(' ')+' '
    requireMatch(canonical(d.parameters[i])===canonical(phrase))
    if(ref)requireMatch(canonical(d.citations[ref-1].text).includes(canonical(phrase)))
    lines.push('“'+inert(phrase)+'” · **'+n(f.counts[i])+'**'+(ref?' [S'+ref+']':''))
  }
  if(!listed)lines.push(phraseRule(locale))
  return lines.join('\n\n')
}
