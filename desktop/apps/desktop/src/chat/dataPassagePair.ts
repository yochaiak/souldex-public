import {maxDataCitations,textOnlyWarning} from './dataTypes'
import {exactDifference} from './dataCompare'
import type {DataReceipt,DatasetRef,DataPlan} from './dataTypes'

// Only compare the numbers printed in two excerpts. A difference in
// reported figures says nothing about which account is accurate.
const prompts=[
  /^(?:(?:do|check whether) (?:the |these )?(?:two |both )?(?:reports|documents|sources|excerpts) (?:agree|disagree|conflict|contradict each other)|(?:is there a (?:discrepancy|contradiction|conflict)|(?:find|identify) (?:any )?(?:contradictions|discrepancies)) between (?:the |these )?(?:two )?(?:reports|documents|sources|excerpts))(?: (?:on|about|regarding) (.+))?$/iu,
  /^(?:האם )?(?:(?:שני )?ה(?:דוחות|מסמכים|מקורות|קטעים) (?:מסכימים|סותרים זה את זה|תואמים)|(?:יש סתירה|קיימת סתירה|מצא סתירות|מצאי סתירות) בין (?:שני )?ה(?:דוחות|מסמכים|מקורות|קטעים))(?: (?:לגבי|בנוגע ל|על) ?(.+))?$/u,
  /^هل (?:(?:يتفق|يختلف|يتعارض) (?:التقريران|المصدران|المستندان|النصان)|يوجد (?:تعارض|تناقض) بين (?:التقريرين|المصدرين|المستندين))(?: (?:على|بشأن|حول|في) (.+))?$/u
]

type PairQuestion={language:number,topic:string,gap:boolean,differenceOnly?:true,entities?:[string,string],year?:string,invalid?:true}

function unquote(raw:string){
  const quoted=/^(?:"([^"]+)"|“([^”]+)”|«([^»]+)»|״([^״]+)״|'([^']+)')$/u.exec(raw.trim())
  return (quoted?.slice(1).find(Boolean)??raw).trim()
}

// A named-entity difference requires explicit document scope. Otherwise
// a question such as "difference in sales between East and West" may
// concern rows in a structured table and must stay on that route.
function differenceQuestion(query:string):PairQuestion|undefined{
  const en=/^(?:(?:what (?:is|was) (?:the )?|(?:calculate|find|show) (?:the )?)(?:absolute )?difference in) (.+?) between (.+?) (?:and|versus) (.+?)(?: (?:in|for) ([12]\d{3}))? (?:in|across|from|according to) (?:the |these )?(?:two |both )?(?:reports|documents|sources|excerpts)$/iu.exec(query)
  const he=/^(?:מה(?:ו)? (?:ה)?הפרש(?: המוחלט)?|חשבו את ההפרש(?: המוחלט)?) ב[־-]? ?(.+?) בין (.+?) (?:לבין|ובין|ל[־-]?) ?(.+?)(?: בשנת ([12]\d{3}))? (?:לפי|על פי|ב) ?(?:שני )?ה(?:דוחות|מסמכים|מקורות|קטעים)$/u.exec(query)
  const named=en??he
  if(named){
    const topic=unquote(named[1]),left=unquote(named[2]),right=unquote(named[3])
    const entity=(value:string)=>/^(?:\p{L}[\p{L}\p{M}-]* ){1,7}\p{L}[\p{L}\p{M}-]*$/u.test(value)
    const invalid=!/^\p{L}[\p{L}\p{M}]*(?: \p{L}[\p{L}\p{M}]*){0,4}$/u.test(topic)||!entity(left)||!entity(right)||
      topicText(left)===topicText(right)||[named[2],named[3]].some(raw=>raw.trim()===unquote(raw)&&
        /(?:^| )(?:and|or|versus|לבין|ובין|או)(?: |$)/iu.test(raw))
    return {language:en?0:1,topic,gap:true,differenceOnly:true,entities:[left,right],year:named[4],...(invalid?{invalid:true as const}:{})}
  }
  const same=/^(?:(?:what (?:is|was) (?:the )?|(?:calculate|find|show) (?:the )?)(?:absolute )?difference in) (.+?) between (?:the |these )?(?:two |both )?(?:reports|documents|sources|excerpts)$/iu.exec(query)
  const sameAlt=/^(?:what (?:is|was) (?:the )?|(?:calculate|find|show) (?:the )?)(?:absolute )?difference between (?:the |these )?(?:two |both )?(?:reports|documents|sources|excerpts) (?:on|about|regarding|in) (.+)$/iu.exec(query)
  if(same||sameAlt)return {language:0,topic:unquote((same??sameAlt)![1]),gap:true,differenceOnly:true}
  const sameHe=/^(?:מה(?:ו)? (?:ה)?הפרש(?: המוחלט)?|חשבו את ההפרש(?: המוחלט)?) ב[־-]? ?(.+?) בין (?:שני )?ה(?:דוחות|מסמכים|מקורות|קטעים)$/u.exec(query)??
    /^(?:מה(?:ו)? (?:ה)?הפרש(?: המוחלט)?) בין (?:שני )?ה(?:דוחות|מסמכים|מקורות|קטעים) (?:לגבי|בנוגע ל|על) (.+)$/u.exec(query)
  if(sameHe)return {language:1,topic:unquote(sameHe[1]),gap:true,differenceOnly:true}
}

export function agreementQuestion(question:string):PairQuestion|undefined{
  if(question.length>1000||/[\u202a-\u202e\u2066-\u2069]/u.test(question))return
  const query=question.trim().replace(/[?؟.]$/u,'').replace(/\s+/gu,' ')
  const difference=differenceQuestion(query)
  if(difference)return difference
  const q=query.replace(/(?:,? and by how much|,? and what is the difference|,? ומה ההפרש|,? ובכמה|،? وبكم|،? وما الفرق)$/iu,'')
  for(const [language,pattern] of prompts.entries()){
    const match=pattern.exec(q)
    if(!match)continue
    return {language,topic:unquote(match[1]??''),gap:q!==query}
  }
}

const predicate=/^(.+?) (is|are|was|were|reported|recorded|processed|measured|shipped|received|delivered|totaled|totalled|reached|היה|היו|הייתה|כלל|כללה|כללו|דיווח|דיווחה|רשם|רשמה|קיבל|קיבלה|עיבד|עיבדה|שלח|שלחה|بلغ|بلغت|سجل|سجلت|استلم|استلمت|عالج|عالجت) (.+)$/iu
const initial=/^(بلغ|بلغت|سجل|سجلت|استلم|استلمت|عالج|عالجت) (.+?) ([+\p{Sc}−\p{Nd}-].*)$/u
const label=/^([^:]{2,100}): (.+)$/u

// Reuse the same subject boundary to screen ordinary, model-selected
// quotations for competing values, including labels and verb-first Arabic.
export function reading(text:string){
  const direct=label.exec(text)
  if(direct)return {subject:direct[1],verb:':',value:direct[2]}
  const arabic=initial.exec(text)
  if(arabic)return {subject:arabic[2],verb:arabic[1],value:arabic[3]}
  const regular=predicate.exec(text)
  if(regular)return {subject:regular[1],verb:regular[2],value:regular[3]}
}

// Digit substitution is exact. Do not mix scripts inside a number,
// guess what a lone comma means or fold signs with bidi overrides.
function decimal(raw:string,asciiSeparators=false){
  if(raw.length>100)return
  const groups=[/[0-9]/u,/[٠-٩]/u,/[۰-۹]/u].map(p=>p.test(raw))
  if(groups.filter(Boolean).length!==1)return
  const x=raw.replace('−','-')
  const ascii=groups[0]?x:x.replace(/[٠-٩۰-۹]/gu,d=>String(d.charCodeAt(0)-(groups[1]?0x660:0x6f0)))
  if(groups[0]||asciiSeparators&&!/[٫٬]/u.test(ascii)){
    if(!/^[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3}){2,}|[1-9]\d{0,2},\d{3}(?=\.))(?:\.\d+)?$/u.test(ascii))return
    return ascii.replaceAll(',','')
  }
  if(/^[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:٬\d{3})+)(?:٫\d+)?$/u.test(ascii))
    return ascii.replaceAll('٬','').replace('٫','.')
}

// Structured field records can contain a decimal dot alongside a single
// Arabic digit script. The same unambiguous ASCII grouping rule applies.
export const measurementDecimal=(raw:string)=>decimal(raw,true)

const ambiguous=new Set(('we i our it they its this that those these their each current previous last next yesterday today '+
  'company organization report document source year month week period date id code reference account number version serial '+
  'all total net gross actual overall quarterly monthly weekly annual approximately roughly nearly about over under more less almost minimum maximum up down between around pending only excluding included incomplete solely '+
  'אני אנחנו שלנו שלהם זה זו הם הוא היא הדוח החברה הארגון השנה היום אמש אתמול כלל סך חזוי צפוי כמות מספר בערך כמעט לפחות לכל היותר מזהה קוד תאריך '+
  'نحن هي هو هذا هذه الشركة التقرير السنة اليوم أمس تقريبا حوالي أكثر أقل جميع مجموع إجمالي معرف رقم تاريخ').split(' '))
const topicText=(s:string)=>s.trim().toLowerCase().replace(/^(?:the|an?) /u,'')

function measure(text:string,topic:string){
  if(text.length>320||!text.endsWith('.')||/[\r\n\p{C}]/u.test(text))return
  const atom=reading(text.slice(0,-1))
  if(!atom)return
  const {subject,verb,value}=atom
  const words=subject.replace(/^(?:the|an?) /iu,'').split(' ')
  if(words.length<2||words.length>8||!words.every(w=>/^\p{L}[\p{L}\p{M}-]*$/u.test(w))||
    !/^[\p{Lu}\p{Script=Hebrew}\p{Script=Arabic}]/u.test(words[0]))return
  // When a period is given, require the identical calendar year. Dates,
  // ranges and other secondary numerals are not part of the quantity.
  const year=/ (?:in|for|בשנת|في عام) (?:[12][0-9]{3}|[١٢][٠-٩]{3}|[۱۲][۰-۹]{3})$/u.exec(value)
  const n=/^(\p{Sc}?)([+−-]?[\p{Nd}.,٫٬]+)([%٪]?)( .+)?$/u.exec(value.slice(0,year?.index))
  if(!n||n[1]&&n[3])return
  const amount=decimal(n[2])
  if(!amount)return
  const tail=n[4]??''
  if(!/^(?: [\p{L}\p{M}]{2,24}){0,5}$/u.test(tail))return
  const terms=[...words,...tail.trim().split(' ')]
  if(terms.some(w=>ambiguous.has(w.toLowerCase())||/^[א-ת]/u.test(w)&&
    caution.has(w.replace(/^ו?[הבלמכ]/u,'')))||/\b(?:in|for|on|since|during|from|through|before|after)\b/iu.test(tail))return
  if(topic){
    const scope=topicText(topic)
    const subjectText=topicText(subject)
    const target=topicText(subject+tail+(year?.[0]??''))
    const full=scope===target||scope===subjectText||scope===topicText(subject+tail)
    // A topic that names just the measured item still has to identify
    // a unique source statement. Its full entity must match on both sides.
    const item=scope===topicText(tail)&&scope.length>=3
    if(!scope||!full&&!item)return
  }
  // Preserve the entire printed unit, capitalization, entity, verb
  // and scale. Nothing is inherited from a neighboring passage.
  const attributes=[verb,n[1],n[3],tail,year?.[0]]
  return {frame:JSON.stringify([subject,...attributes]),groupFrame:JSON.stringify(attributes),
    amount,subject,tail,currency:n[1],percent:n[3],year:year&&decimal(year[0].match(/\p{Nd}+$/u)![0])}
}

// Context is never concatenated to construct a measurement. Require
// independent whole sentences. A correction elsewhere in either source,
// even on a different line, invalidates the comparison.
const caution=new Set(('corrections amended superseded revision revised withdrawn provisional preliminary draft invalid '+
  'outdated cancelled canceled rejected disputed estimates inaccurate mistake error wrong erroneous unreliable obsolete '+
  'conditional alternatively excludes exclude excluding exception exceptions subject adjusted adjustment amended '+
  'forecasts approximate approximately later earlier contrary replacement illustrative example hypothetical suggested '+
  'alleged planned fabricated fictional previous subsequent disregarded omitted corrected applies disclaimer validation rescinded supersedes '+
  'שגוי שגויה בוטל בוטלה תוקן תוקנה טעות אומדן תחזית משוער משוערת טיוטה מלבד למעט פרט בניכוי לכאורה דוגמה לדוגמה '+
  'تصحيح خطأ تقديري تقدير مسودة مثال باستثناء عدا إلا لاحقا خاطئ مبدئي ملغى').split(' '))
// A date, unit or scale elsewhere in the document could qualify
// otherwise identical sentences. Do not inherit it by proximity.
const qualifier=new Set(('year years calendar fiscal period quarter month week annual monthly quarterly weekly today '+
  'january february march april may june july august september october november december '+
  'currency units unit scale thousand thousands million millions billion billions usd ils eur gbp dollars shekels euros '+
  'הנתונים נתונים הסכומים סכומים מטבע יחידות באלפים במיליונים באחוזים אלפי מיליוני שקל שקלים '+
  'שנה לשנת השנה רבעון ברבעון חודשי שנתי חודש בחודש ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר '+
  'السنة المالية شهر الربع الفترة عملة وحدات البيانات الأرقام ألف مليون مليار بالآلاف بالملايين '+
  'يناير فبراير مارس أبريل مايو يونيو يوليو أغسطس سبتمبر أكتوبر نوفمبر ديسمبر').split(' '))
// A condition in a neighboring sentence can change which observations
// were counted. Never assume a common population, location or schedule
// from the repetition of a group label.
const contextScope=new Set(('scope report reports covers covered coverage branch branches territory territories region regions '+
  'subsidiary division location district country population cohort group groups sample subset subsets category categories '+
  'includes include included including excluded excludes exclude excluding limited only solely restricted separately '+
  'contains represents applies applicable respective except minus plus incomplete unverified unaudited '+
  'monday tuesday wednesday thursday friday saturday sunday daily weekly weekdays weekend weekends shift '+
  'דוח דוחות סניף סניפים חברה קבוצה קבוצות אוכלוסיה אוכלוסייה מחוז אזור אזורים מדגם פלח תחום '+
  'מתייחס מתייחסת מתייחסים מתייחסות כולל כוללת כוללים כוללות נכלל נכללו נכללה בנפרד חוץ בלבד אומדן משוער חלקי '+
  'تقرير منطقة مجموعة يشمل تشمل استثناء فقط باستثناء').split(' '))

function qualifies(text:string){
  if(/n['’]t\b/iu.test(text))return true
  const words=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/\p{L}+/gu)??[]
  return words.some(w=>contextScope.has(w)||/^[א-ת]/u.test(w)&&
    [w.replace(/^ו?[הבלמכ]/u,''),w.replace(/^ו?[בלמכ]?ה/u,'')].some(x=>contextScope.has(x)||caution.has(x)))
}

type Measurement=NonNullable<ReturnType<typeof measure>>
type Statement={id:number,text:string,measurement?:Measurement}
const relation=(s:string)=>' '+topicText(s)+' '
function relevant(sentences:Statement[],topic:string){
  const hits=sentences.filter(s=>s.measurement&&(!topic||measure(s.text,topic)))
  if(hits.length!==1)return
  const match=hits[0]
  const measurement=match.measurement!
  const subject=relation(measurement.subject)
  for(const other of sentences){
    if(other===match)continue
    const value=other.measurement
    if(value){
      // Extra measurements need an explicit topic and a different
      // entity. A repeated or qualified version of this entity blocks.
      const label=relation(value.subject)
      if(!topic||label.includes(subject)||subject.includes(label)||
        label.trim().split(' ')[0]===subject.trim().split(' ')[0])return
    }else if(relation(other.text.slice(0,-1)).includes(subject))return
  }
  return {...match,measurement}
}

// An explicit entity label and measurement bind a different subject in
// each complete source. The same label appearing elsewhere in either
// document makes that entity's source ambiguous.
function namedPair(documents:Map<string,Statement[]>,request:PairQuestion){
  if(!request.entities||request.invalid)return
  const selected=[]
  for(const entity of request.entities){
    const subject=relation(entity)
    const candidates=Array.from(documents,([id,items])=>({id,items})).filter(doc=>
      doc.items.some(s=>s.measurement&&relation(s.measurement.subject)===subject))
    if(candidates.length!==1)return
    const doc=candidates[0],match=relevant(doc.items,entity)
    if(!match||relation(match.measurement.subject)!==subject||
      topicText(match.measurement.tail)!==topicText(request.topic)||
      request.year&&match.measurement.year!==request.year)return
    for(const [id,items] of documents){
      if(id===doc.id)continue
      for(const item of items){
        const label=relation(item.measurement?.subject??item.text.slice(0,-1))
        if(label.includes(subject)||item.measurement&&subject.includes(label))return
      }
    }
    selected.push({document:doc.id,match})
  }
  const [a,b]=selected
  if(a.document!==b.document&&a.match.measurement.groupFrame===b.match.measurement.groupFrame)return [a.match,b.match]
}

export function passagePair(d:DataReceipt,request:NonNullable<ReturnType<typeof agreementQuestion>>,
                            eligible:(i:number)=>boolean){
  const c=d.citations
  // Planner searches can retrieve a plausible pair from a much larger
  // set. Only full coverage can support cross-document conclusions.
  if(!pairCoverage(d))return
  if(d.investigation){
    const {steps,stop}=d.investigation
    const ids=new Set(steps.flatMap(s=>s.passageIds??[]))
    if(stop||ids.size!==c.length||c.some((_,i)=>!ids.has(i+1))||steps.some(s=>s.limited||s.approximate||s.preview))return
  }
  const documents=new Map<string,Statement[]>()
  for(const [i,source] of c.entries()){
    if(!source.id||!source.name||!eligible(i))return
    const sentences=documents.get(source.id)??[]
    documents.set(source.id,sentences)
    for(const text of source.text.trim().split(/(?<=\.)\s+/u)){
      if(!text.endsWith('.')||/[\r\n\p{C}]/u.test(text)||
        text.toLowerCase().match(/[\p{L}\p{M}]+/gu)?.some(w=>caution.has(w)))return
      const measurement=measure(text,'')
      if(!measurement&&(qualifies(text)||text.toLowerCase().match(/[\p{L}\p{M}]+/gu)?.some(w=>qualifier.has(w))||
        !/^\p{L}[\p{L}\p{M} ,’'-]{5,}\.$/u.test(text)||
        text.split(' ').length<3||/\b(?:they|it|these|those|this|above|below|figure|figures|amounts?|values?|results?)\b/iu.test(text)))return
      sentences.push({id:i+1,text,measurement})
    }
  }
  if(documents.size!==2||new Set(c.map(source=>source.name)).size!==2)return
  const pair=request.entities?namedPair(documents,request):Array.from(documents.values(),items=>relevant(items,request.topic))
  if(!pair)return
  const [left,right]=pair
  if(!left||!right||!request.entities&&left.measurement.frame!==right.measurement.frame)return
  const a=left.measurement,b=right.measurement
  const delta=exactDifference(a.amount,b.amount)
  if(delta===undefined)return
  const summary=request.differenceOnly?'':(delta==='0'?[
    'The two excerpts report the same figure.',
    'שני הקטעים מציגים את אותו הנתון.',
    'يعرض المقتطفان الرقم نفسه.'
  ]:[
    'The two excerpts report different figures.',
    'שני הקטעים מציגים נתונים שונים.',
    'يعرض المقتطفان رقمين مختلفين.'
  ])[request.language]
  const unit=a.percent?[' percentage points',' נקודות אחוז',' نقطة مئوية'][request.language]:a.tail
  const gap=request.gap?['Absolute difference','הפרש מוחלט','الفرق المطلق'][request.language]+
    ' · **'+a.currency+delta.replace(/^-/u,'')+unit+'**':''
  return {summary,gap,sources:[left,right]}
}

// A summary with empty terms asks for both full text layers. Searching
// for the topic could hide a qualification or a second conflicting value.
export function pairPlan(refs:DatasetRef[],hasPlanner:boolean):DataPlan|'planner'|undefined{
  // Match the existing short-collection preparation budget.
  if(refs.some(r=>r.live||r.skipped||!Number.isSafeInteger(r.files)||r.files<1||
    !Number.isSafeInteger(r.bytes)||r.bytes<1)||new Set(refs.map(r=>r.id)).size!==refs.length||
    refs.reduce((n,g)=>n+g.files,0)!==2)return
  if(refs.reduce((n,g)=>n+g.bytes,0)>8*1024*1024)return hasPlanner?'planner':undefined
  return {kind:'summary',table:'*',terms:'',join:'',left:'',right:'',filters:[],group:[],metrics:[],
    sort:'',descending:false,limit:0,format:'none',explain:false}
}

export function pairCoverage(d:DataReceipt){
  const c=d.coverage,n=d.citations.length
  if(!c||n<2||n>maxDataCitations||c.documents!==2||c.representedDocuments!==2||c.matchedDocuments!==2||
    c.sections!==c.representedSections||c.passages!==n||c.matchedPassages!==n||
    d.total!==String(n)||d.matched!==String(n)||!d.complete||d.limited||d.approximate||d.ocrDocuments||
    !d.warnings.every(w=>w===textOnlyWarning)||d.sources.length!==2||d.rows.length||d.columns.length)return false
  let sections=0
  const names=new Set<string>()
  for(const id of ['t0','t1']){
    const passages=d.citations.filter(x=>x.id===id).sort((a,b)=>a.passage!-b.passage!)
    const name=passages[0]?.name
    if(!name||names.has(name)||!d.sources.includes(name))return false
    names.add(name)
    const seen=new Set<string>()
    let section=0
    for(const [i,x] of passages.entries()){
      if(x.name!==name||x.passage!==i+1||!x.section||x.section!==section&&x.section!==section+1||
        !x.location||seen.has(x.location)||x.location.includes(' · +'))return false
      seen.add(x.location)
      section=x.section
    }
    sections+=section
  }
  return c.sections===sections&&d.citations.every(x=>x.id==='t0'||x.id==='t1')
}

// A worker may retain only a prefix of a long summary. A planner may
// try a different retrieval, but a sample never establishes a match.
export function canRetryPair(d:DataReceipt){
  const c=d.coverage
  return d.limited&&!d.approximate&&!d.ocrDocuments&&c?.documents===2&&c.matchedDocuments===2&&
    c.representedDocuments===2&&c.passages===c.matchedPassages&&c.passages>d.citations.length&&
    d.warnings.every(w=>w===textOnlyWarning||w==='Selected excerpts only. Counts refer to extracted passages.')&&
    d.citations.every(x=>!x.ocr&&!x.stamp&&!x.bibliography&&!x.editorial&&!x.headingMatch&&!x.incompleteMetadata)
}
