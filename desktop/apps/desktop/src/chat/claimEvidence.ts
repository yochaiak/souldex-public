import {overlap,terms} from './pantheon-source.js'
import type {Locale,WebSource} from './kinds'
import type {FactualAudit} from './factualReliability'

const sentences=new Intl.Segmenter('und',{granularity:'sentence'})
const references=/\[S\d+\]/giu
const withoutReferences=(s:string)=>s.replace(references,' ')
const words=(s:string)=>terms(s.replace(/\p{Nd}/gu,' '))
const numeric=/(?<!\p{N})[+\-±]?\p{Sc}?\d+(?:[.,]\d+)*(?:[eE][+\-]?\d+)?[%‰]?(?!\p{N})/gu

// Decimal digits are contiguous in Unicode in groups of ten. Keep the
// original spelling in the output and never round via floating point.
function decimal(digit:string){
  const cp=digit.codePointAt(0)!
  let start=cp
  while(/\p{Nd}/u.test(String.fromCodePoint(start-1)))start--
  return String((cp-start)%10)
}

function normalized(s:string){
  return withoutReferences(s).normalize('NFC').replace(/\p{Cf}/gu,'').replace(/\p{Nd}/gu,decimal)
    .replace(/−/gu,'-').replace(/([\p{L}\d])-(?=\d)/gu,'$1 ')
    .replace(/[٪％]/gu,'%').replace(/[٫．]/gu,'.').replace(/٬/gu,'')
    .replace(/(\d)\s+(?=[%‰])/gu,'$1').replace(/(\p{Sc})\s+(?=\d)/gu,'$1')
    .replace(/(\d)[\u00a0\u202f ](?=\d{3}(?!\d))/gu,'$1')
    .replace(/(\d),(?=\d{3}(?:,\d{3})*(?:\D|$))/gu,'$1')
    .replace(/(\d),(?=\d)/gu,'$1.')
}

const numbers=(s:string)=>normalized(s).match(numeric)??[]
const parts=(s:string)=>[...sentences.segment(s)].flatMap(p=>p.segment.split(/(?<=[;؛])/u))
type Passage={id:number,text:string,figures:string[],tokens:Set<string>}
type Group={heading:string,ids:Set<number>}

function index(web:readonly Pick<WebSource,'text'>[]){
  return web.map((page,i)=>page.text.split(/[\n\f]/u).flatMap(parts).flatMap(line=>{
    const text=line.trim(),figures=numbers(text)
    return text&&!/[\[\]<>\p{C}]|https?:\/\/|www\.|[?？؟]["'”’]*$/iu.test(text)?[{id:i+1,text,figures,tokens:words(text)}]:[]
  }))
}

// A single citation cannot join a date from one paragraph to a value
// from another one. Prefer the passage about the actual subject when a
// page has multiple measurements. Translated prose can have no shared
// terms at all, in which case only the numeric constraint is available.
function match(claim:string,figures:string[],passages:Passage[]){
  const focus=words(withoutReferences(claim))
  let best=0, score=-1, selected:Passage|undefined
  const statement=normalized(claim)
  const wanted=[...statement.matchAll(numeric)]
  for(const p of passages){
    if(!p.figures.length)continue
    const shared=overlap(focus,p.tokens)
    best=Math.max(best,shared)
    if(shared<=score)continue
    const evidence=normalized(p.text)
    const available=[...evidence.matchAll(numeric)]
    let from=0
    for(const [i,value] of figures.entries()){
      const at=available.findIndex((hit,j)=>j>=from&&hit[0]===value&&
        compatibleFigure(statement,wanted[i],evidence,hit))
      if(at<0){from=-1;break}
      from=at+1
    }
    if(from>=0){selected=p;score=shared}
  }
  return score===best?selected:undefined
}

// Check a measurement's immediate scope as well as its digits. Use a
// closed list of grammatical operators and standard units. There are no
// domain-specific field names or translations of unknown measurements.
const relation=/^(.{2,140}?)(?: (is|are|was|were|equals?|reported|recorded|measured|total(?:l)?ed|rose|risen|increased|increase|grew|fell|decreased|declined|dropped|reached|was estimated at|היה|הייתה|היו|עלה|עלתה|ירד|ירדה|נמדד|נמדדה|הסתכם|הסתכמה)|:)(?: (?:at|by|to|about|roughly|approximately|estimated|around|almost|at least|at most|up to|between|more than|less than|כ|בערך|לפחות|לכל היותר))?$/iu
const categories=[
  /\b(?:about|roughly|approximately|estimated|estimate|around|almost|nearly|preliminary|provisional|projected|forecast)\b|(?:בערך|משוער|הערכה|אומדן|חזוי|זמני)/iu,
  /\b(?:at least|more than|greater than|above|minimum)\b|(?:לפחות|יותר מ|מעל|מינימום)/iu,
  /\b(?:at most|up to|less than|below|maximum|no more than)\b|(?:לכל היותר|עד |פחות מ|מתחת|מקסימום)/iu,
  /\b(?:not|no|never|without|excluding|except|unconfirmed|unaudited|unverified|denied)\b|(?:לא |ללא |מלבד |למעט )/iu,
  /\b(?:rose|risen|increased|increase|grew|growth|higher|gain|gained)\b|(?:עלה|עלתה|עלייה|גידול)/iu,
  /\b(?:fell|decreased|declined|dropped|fall|lower|loss|lost|decrease)\b|(?:ירד|ירדה|ירידה|הפסד)/iu
]
const scales=new Map([
  ['thousand','1e3'],['thousands','1e3'],['אלף','1e3'],
  ['million','1e6'],['millions','1e6'],['מיליון','1e6'],['מליון','1e6'],
  ['billion','1e9'],['billions','1e9'],['מיליארד','1e9'],
  ['trillion','1e12'],['trillions','1e12'],['טריליון','1e12']
])
const units=new Map([
  ['percent','%'],['percentage','%'],['אחוז','%'],['אחוזים','%'],
  ['usd','USD'],['us dollar','USD'],['us dollars','USD'],['dollar','dollar'],['dollars','dollar'],
  ['eur','EUR'],['euro','EUR'],['euros','EUR'],['gbp','GBP'],['ils','ILS'],
  ['cad','CAD'],['canadian dollar','CAD'],['canadian dollars','CAD'],
  ['aud','AUD'],['australian dollar','AUD'],['australian dollars','AUD'],
  ['shekels','ILS'],['שקלים','ILS'],['שקל','ILS'],['kg','kg'],['kilograms','kg'],['kilogram','kg'],['קילוגרם','kg'],['קילוגרמים','kg'],
  ['g','g'],['grams','g'],['gram','g'],['גרם','g'],['גרמים','g'],['milligrams','mg'],['milligram','mg'],['מיליגרם','mg'],
  ['litres','L'],['liters','L'],['litre','L'],['liter','L'],['ליטר','L'],['ליטרים','L'],
  ['seconds','s'],['second','s'],['שנייה','s'],['שניות','s'],['minutes','min'],['minute','min'],['דקה','min'],['דקות','min'],
  ['hours','h'],['hour','h'],['שעה','h'],['שעות','h'],['days','d'],['day','d'],['יום','d'],['ימים','d'],
  ['working day','workday'],['working days','workday'],['business day','workday'],['business days','workday'],['יום עבודה','workday'],['ימי עבודה','workday'],
  ['calendar day','calendar-day'],['calendar days','calendar-day'],['יום קלנדרי','calendar-day'],['ימים קלנדריים','calendar-day'],
  ['week','week'],['weeks','week'],['שבוע','week'],['שבועות','week'],['month','month'],['months','month'],['חודש','month'],['חודשים','month'],
  ['years','year'],['year','year'],['שנה','year'],['שנים','year'],['bytes','B'],['byte','B']
])
export function measurementUnit(label:string){
  const symbol=/^(?:kg|g|mg|μg|mL|ml|L|m|cm|mm|km|ms|s|B|kB|KB|Kb|MB|Mb|GB|Gb|TB|Tb|KiB|MiB|GiB|TiB)$/u.test(label)
  return symbol?label:units.get(label.toLowerCase())
}
export const measurementModifiers=(text:string)=>categories.map(pattern=>pattern.test(text))
const key=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/^the\s+/u,'').replace(/\s+/gu,' ').trim()
function scope(line:string,hit:RegExpMatchArray){
  const before=line.slice(0,hit.index).trim()
  const after=line.slice(hit.index!+hit[0].length).trim()
  const phrase=relation.exec(before.replace(/\b(?:not|never) /giu,''))
  const tail=after.match(/^[\p{L}]{1,18}(?: [\p{L}]{1,18}){0,3}/u)?.[0].split(' ')??[]
  const scale=scales.get(tail[0]?.toLowerCase())
  const labelIndex=scale?1:0
  const label=tail[labelIndex]??''
  const unit=measurementUnit(tail.slice(labelIndex,labelIndex+2).join(' '))??measurementUnit(label)
  const rate=after.match(/(?:^|\s)(?:per|לכל) ([\p{L}]{1,18})\b/iu)?.[1]
  const noun=phrase&&!unit&&label&&!/^(?:in|on|at|from|for|as|during|since|by|per|of|and|or|before|after|when|where|was|were|is|to|compared|reported|recorded|measured|more|less|בשנת|בכל|לפי|במהלך|לעומת|לכל)$/iu.test(label)?key(label):undefined
  // The sentence-sized window bounds qualifiers to this passage. A
  // negation or approximation cannot be discarded as a stop word.
  return {subject:phrase&&key(phrase[1]),scale,unit,noun,rate:rate&&key(rate),modifiers:measurementModifiers(line)}
}

function compatibleFigure(claim:string,wanted:RegExpMatchArray,source:string,hit:RegExpMatchArray){
  const a=scope(claim,wanted),b=scope(source,hit)
  if(a.scale!==b.scale||a.unit!==b.unit||a.rate!==b.rate||a.noun&&a.noun!==b.noun)return false
  if(a.modifiers.some((value,i)=>value!==b.modifiers[i]))return false
  // A specifically labeled numerical statement needs its own label.
  // Untranslated or differently scoped labels are left for the quoted
  // evidence fallback. Bare identifiers retain the literal check.
  if(a.subject&&(!b.subject||a.subject!==b.subject))return false
  return true
}

// A citation reference alone cannot support invented prose. Require the
// substantive terms and qualifiers together in a single cited passage.
// Explicitly cited, coordinated fragments can have separate witnesses.
const reporting=new Set(['both','matter','matters','source','sources','reported','reports','report','according',
  'stated','states','says','said','findings','evidence','page','pages','מציינים','מציין','מדווח','מדווחים','מקור','מקורות'])
const causal=/\b(?:cause(?:s|d)?|because|proves?|proven|due to|led to|results? in|driven by)\b|(?:גרם ל|נגרם|כתוצאה מ|מוכיח)/iu
const anchors=(text:string)=>[...words(withoutReferences(text))].filter(w=>!reporting.has(w))
const flags=(text:string)=>[...measurementModifiers(withoutReferences(text)),causal.test(withoutReferences(text))]
const citationGroup=/\[S\d+\](?:\s*\[S\d+\])*/giu
type Support={passages:Passage[],groups?:Set<number>[]}

function proseMatches(claim:string,passages:Passage[]){
  const wanted=anchors(claim),qualifiers=flags(claim)
  if(!wanted.length)return []
  return passages.filter(p=>wanted.every(w=>p.tokens.has(w))&&
    flags(p.text).every((v,i)=>v===qualifiers[i]))
}

// A term match or a shared measurement is a candidate witness, never a
// proof of entailment. Only publish model wording when it is the entire
// original statement (apart from Markdown, spacing and end punctuation).
// The caller uses the source sentence itself for matching paraphrases.
function wording(text:string){
  let value=withoutReferences(text).normalize('NFC')
    .replace(/\\([*_#~|`])/gu,'$1').replace(/^(?:\s*(?:>\s+|[-*]\s+(?![\d(])))+/u,'').replace(/\s+/gu,' ').trim()
  // Remove only balanced quotation or Markdown wrappers. Mathematical
  // notation such as x*, x², and question marks must stay distinguishable.
  const wrappers=[['“','”'],['"','"'],['**','**'],['__','__']]
  for(const [start,end] of wrappers)if(value.startsWith(start)&&value.endsWith(end)&&value.length>start.length+end.length){
    value=value.slice(start.length,-end.length).trim();break
  }
  return value.replace(/[.。]$/u,'').trim()
}
const literal=(claim:string,p:Passage)=>wording(claim)===wording(p.text)

const structuralLabel=/^(?:source|sources|reference|references|metric|measurement|measure|value|amount|quantity|unit|year|date|period|category|item|result|observation|מקור|מקורות|מדד|ערך|כמות|יחידה|שנה|תאריך|תקופה|קטגוריה|פריט|תוצאה)$/iu
function tableTerms(s:string){
  const text=withoutReferences(s).trim()
  return structuralLabel.test(text)?[]:[...words(text)]
}

// A tabulated measurement may only rewrite a complete simple declarative
// source statement. These templates supply the omitted grammatical join
// between a row label, its column label and the cell value. They neither
// drop conditions nor borrow a figure from another clause of a source.
function tableLiteral(labels:string[],heading:string,value:string,p:Passage){
  const subject=[...labels,heading].map(s=>withoutReferences(s).trim())
    .filter(s=>s&&!structuralLabel.test(s)).join(' ')
  if(!subject)return false
  const valueText=withoutReferences(value).trim()
  const templates=[' ',': ',' is ',' are ',' was ',' were ',' היה ',' הייתה ',' היו ']
  return templates.some(join=>literal(subject+join+valueText,p)||literal('The '+subject+join+valueText,p))
}

function proseSupport(claim:string,passages:Passage[]):Support|undefined{
  const direct=proseMatches(claim,passages)
  if(direct.length)return {passages:direct}
  // A citation list at the end cannot join disconnected propositions. For
  // neutral coordinated fragments, retain the citation on its own fragment.
  // A substantive or qualified predicate outside the references is rejected.
  const refs=[...claim.matchAll(citationGroup)]
  if(refs.length<2||flags(claim).some(Boolean))return
  const witnesses:Passage[]=[],groups:Set<number>[]=[]
  let start=0
  for(const [index,ref] of refs.entries()){
    const fragment=claim.slice(start,ref.index).trim()
    if(index&&!/^(?:,?\s*(?:and\b|as well as\b|וכן\s|וגם\s))/iu.test(fragment))return
    const ids=cited(ref[0])
    const matches=proseMatches(fragment,passages.filter(p=>ids.includes(p.id)))
    if(!matches.length)return
    witnesses.push(...matches)
    groups.push(new Set(matches.map(p=>p.id)))
    start=ref.index+ref[0].length
  }
  if(anchors(claim.slice(start)).length)return
  return {passages:witnesses,groups}
}

// Match the entire wording, units and all other figures, including
// time qualifiers. Different statements are never averaged or resolved
// by host popularity. Only short, plain, quoted evidence may be shown.
const quotePassage=(p:Passage)=>'“'+p.text.replace(/[\\*_#~|`]/gu,'\\$&')+'” [S'+p.id+']'
const plainComparison=(p:Passage)=>p.text.length<=135&&p.figures.length<=4&&/^[\p{L}\p{N}\p{M}\p{Sc}\s.,:،。%٪±+−–־-]+$/u.test(p.text)
const comparisonText=(p:Passage)=>normalized(p.text).replace(/\s+/gu,' ').replace(/[.。]+$/u,'')
type Frames=Map<string,Map<string,Passage[]>>

function addFrame(frames:Frames,key:string,value:string,passage:Passage){
  const byValue=frames.get(key)??new Map<string,Passage[]>()
  byValue.set(value,[...(byValue.get(value)??[]),passage])
  frames.set(key,byValue)
}

function differences(frames:Frames){
  const related=new Map<Passage,string[][]>()
  for(const rows of frames.values()){
    if(rows.size<2)continue
    const entries=[...rows.values()].flat()
    // Repeated wording on a page is harmless. Different values on the
    // same page may instead be a series, so withhold this comparison.
    const pageValues=[...rows.values()].flatMap(value=>[...new Set(value.map(p=>p.id))])
    if(new Set(pageValues).size!==pageValues.length)continue
    const distinct=new Map<number,Passage>()
    for(const p of entries)if(!distinct.has(p.id))distinct.set(p.id,p)
    const quotes=[...distinct.values()].sort((a,b)=>a.id-b.id).map(quotePassage)
    for(const p of entries)related.set(p,[...(related.get(p)??[]),quotes])
  }
  return related
}

function comparableValue(value:string){
  const m=/^([+-]?)(\p{Sc}?)(\d+)(?:\.(\d+))?([%‰]?)$/u.exec(value)
  if(!m)return value
  const [,sign,currency,integer,fraction='',unit]=m
  const whole=integer.replace(/^0+(?=\d)/u,''),remainder=fraction.replace(/0+$/u,'')
  const negative=sign==='-'&&(whole!=='0'||remainder)?'-':''
  return negative+currency+whole+(remainder?'.'+remainder:'')+unit
}

// A read-only projection for the conversation evidence view. The quote is
// retained by the caller. Preserve the full comparison wording around the
// selected value so dates, units, qualifiers and other figures remain part
// of its identity.
export function literalMeasurements(text:string){
  const p:Passage={id:0,text,figures:numbers(text),tokens:words(text)}
  if(!p.figures.length||!plainComparison(p)||causal.test(text))return []
  const line=comparisonText(p).replace(/\b(was|were|is|are) (?:reported|recorded|measured) (?:as|at)(?= [+-±]?\p{Sc}?\d)/giu,'$1')
  return [...line.matchAll(numeric)].flatMap(hit=>{
    if(/^(?:19|20)\d\d$/u.test(hit[0]))return []
    const measure=scope(line,hit),before=line.slice(0,hit.index).trim(),after=line.slice(hit.index+hit[0].length)
    const subject=relation.exec(before)?.[1]?.trim()
    if(!subject||!measure.subject||measure.modifiers[3]||!/(?:\p{L}{2})/u.test(subject))return []
    if(after.trim()&&!measure.unit&&!measure.scale&&!measure.noun&&!/[%‰\p{Sc}]/u.test(hit[0]))return []
    const frame=line.slice(0,hit.index)+hit[0].replace(/[\d.,+\-±]+/gu,'#')+after
    return [{subject,subjectKey:measure.subject,frame,value:comparableValue(hit[0]),unit:measure.unit,scale:measure.scale,noun:measure.noun}]
  })
}

function comparisons(passages:Passage[]){
  const frames:Frames=new Map()
  for(const p of passages){
    if(!p.figures.length||!plainComparison(p))continue
    // Preserve the full label, tense, units, other figures and suffix.
    // A simple reporting phrase can introduce the same measured quantity.
    const line=comparisonText(p).replace(/\b(was|were|is|are) (?:reported|recorded|measured) (?:as|at)(?= [+-±]?\p{Sc}?\d)/giu,'$1')
    for(const m of line.matchAll(numeric)){
      const before=line.slice(0,m.index),after=line.slice(m.index+m[0].length)
      if(!/\p{L}{3}/u.test(before)||/^(?:19|20)\d\d$/u.test(m[0]))continue
      const measurement=scope(line,m)
      if(after&&!/[%‰\p{Sc}]/u.test(m[0])&&!/^\s*\p{L}{1,5}$/u.test(after)&&
        !(measurement.subject&&(measurement.unit||measurement.scale||measurement.noun)))continue
      const key=before+m[0].replace(/[\d.,+\-±]+/gu,'#')+after
      addFrame(frames,key,comparableValue(m[0]),p)
    }
  }
  return differences(frames)
}

// Compare explicit affirmative/negative wording with otherwise identical
// scope. Avoid connective clauses, exceptions and hedges whose negation
// may have a narrower meaning. Present both passages, without choosing one.
function polarityComparisons(passages:Passage[]){
  const frames:Frames=new Map()
  for(const p of passages){
    if(!plainComparison(p))continue
    const line=comparisonText(p)
    if(/[,،:]|\b(?:and|or|but|unless|except|only|if|whether|necessarily|possibly|always|sometimes|because)\b|(?:אבל|אלא|למעט|בהכרח|ייתכן|לפעמים)/iu.test(line)||causal.test(line))continue
    if(/^(?:it|this|that|they|we|he|she|these|those)\b/iu.test(line))continue
    const negative=/\b(is|are|was|were|can|could|may|might|will|would|has|have|had|does|do|did|should|must) not /iu
    const hebrew=/(^|\s)לא /u
    const hasNegation=negative.test(line)||hebrew.test(line)
    const frame=line.replace(negative,'$1 ').replace(hebrew,'$1')
    if(categories[3].test(frame)||categories.slice(0,3).some(pattern=>pattern.test(line))||anchors(frame).length<2)continue
    addFrame(frames,frame,hasNegation?'negative':'affirmative',p)
  }
  return differences(frames)
}

function claims(line:string){
  // Keep a citation placed just after end punctuation with that sentence.
  const joined=line.replace(/([.!?。！？؟])\s*((?:\[S\d+\]\s*)+)/giu,(_,mark,ids)=>' '+ids.trim()+mark+' ')
  return parts(joined).flatMap(sentence=>{
    const result:string[]=[]
    let start=0
    for(const ref of sentence.matchAll(/\[S\d+\](?:\s*\[S\d+\])*/giu)){
      const end=ref.index+ref[0].length
      if(!/\p{Nd}/u.test(withoutReferences(sentence.slice(end))))break
      result.push(sentence.slice(start,end))
      start=end
    }
    result.push(sentence.slice(start))
    return result.map(c=>c.trim()).filter(Boolean)
  })
}

const cells=(row:string)=>row.trim().replace(/^\||\|$/gu,'').split(/(?<!\\)\|/u).map(cell=>cell.trim())
const divider=(line:string)=>line.includes('|')&&cells(line).every(c=>/^:?-+:?$/u.test(c))
const cited=(s:string)=>[...new Set([...s.replace(/`[^`]*`/gu,'').matchAll(/\[S([1-9]\d?)\]/giu)].map(m=>Number(m[1])))]

// This verifies citation scope and literal figures, not logical entailment.
// Retain independently supported claims on a partially rejected line.
export function evidenceReview(text:string,web:readonly Pick<WebSource,'text'>[],title=''){
  const pages=index(web),figureDifferences=comparisons(pages.flat()),polarityDifferences=polarityComparisons(pages.flat())
  const conflicts=new Set<string[]>(),disagreements=new Set<string[]>(),groups:Group[]=[],rejected=new Set<number>()
  const unsupported=new Set<string>(),output:string[]=[]
  const audit:FactualAudit={version:1,risk:'complex',revised:false,claims:[],counts:{source:0,computed:0,provisional:0,omitted:0}}
  function mark(claim:string,status:'source'|'omitted'){
    const kind=numbers(claim).length?'quantity':causal.test(claim)?'implication':'explanation'
    audit.claims.push({kind,status});audit.counts[status]++
  }
  function reject(i:number,claim:string){rejected.add(i);mark(claim,'omitted')}
  const idsFor=(s:string)=>cited(s).filter(id=>!!pages[id-1])
  let group:Group|undefined,supported=0,uncited=0,discardedReferences=0,quoted=0
  function check(claim:string,ids:number[],i:number){
    const figures=numbers(claim)
    const values=ids.flatMap(id=>pages[id-1])
    const found=figures.length?match(claim,figures,values):undefined
    let support:Support|undefined
    if(found){
      // Keep only citations that independently match the figures and the
      // best available subject overlap. A supplied extra ID is not evidence.
      const focus=words(claim),score=overlap(focus,found.tokens)
      const matches=ids.flatMap(id=>{
        const candidate=match(claim,figures,pages[id-1])
        return candidate&&overlap(focus,candidate.tokens)===score?[candidate]:[]
      })
      support={passages:matches}
    }else if(!figures.length)support=proseSupport(claim,values)
    if(!support?.passages.length){
      reject(i,claim)
      if(!ids.length)uncited++
      for(const n of figures)unsupported.add(n)
      return
    }
    let disputed:Passage|undefined
    for(const p of support.passages){
      const numeric=figureDifferences.get(p)??[],polarity=polarityDifferences.get(p)??[]
      if(numeric.length||polarity.length)disputed??=p
    }
    const supportedIds=new Set(support.passages.map(p=>p.id))
    return {support,supportedIds,disputed}
  }
  function recordDifferences(support:Support){
    for(const p of support.passages){
      figureDifferences.get(p)?.forEach(quotes=>conflicts.add(quotes))
      polarityDifferences.get(p)?.forEach(quotes=>disagreements.add(quotes))
    }
  }
  function prune(text:string,ids:Set<number>,byGroup?:Set<number>[]){
    let index=0
    return text.replace(citationGroup,group=>{
      const groupIds=cited(group),eligible=byGroup?.[index++]??ids
      const kept=groupIds.filter(id=>eligible.has(id))
      discardedReferences+=groupIds.length-kept.length
      return kept.map(id=>'[S'+id+']').join(' ')
    }).trim()
  }
  function accept(ids:number[],claim:string){
    supported++
    mark(claim,'source')
    for(const id of ids)group?.ids.add(id)
  }
  const lines=text.split('\n')
  for(let i=0;i<lines.length;i++){
    const line=lines[i],item=line.trim()
    if(!item||item==='---'){output.push(line);continue}
    if(/^#+\s/u.test(item)){
      group={heading:withoutReferences(item.replace(/^#+\s+|\*/gu,'')).trim().slice(0,70),ids:new Set()}
      groups.push(group)
      output.push(line)
      continue
    }
    if(item.includes('|')&&divider(lines[i+1]??'')){
      const header=cells(line),rows:string[]=[]
      const start=i
      i+=2
      for(;i<lines.length&&lines[i].includes('|');i++){
        const row=cells(lines[i]),ids=idsFor(lines[i])
        const sources=idsFor(row.filter(c=>!withoutReferences(c).trim()).join(' '))
        const labels=row.filter(c=>!numbers(c).length&&withoutReferences(c).trim())
        const label=labels.join(' ')
        if(!ids.length||row.length!==header.length){reject(i,lines[i]);continue}
        // An original table may retain multiple values per row when the
        // column headers and row are copied directly from the same source.
        const dataColumns=header.map((_,j)=>j).filter(j=>!cited(row[j]).length||!!withoutReferences(row[j]).trim())
        const exactTables=ids.filter(id=>{
          const source=web[id-1].text.split('\n')
          const same=(a:string[],b:string[])=>a.length===b.length&&a.every((v,j)=>wording(v)===wording(b[j]))
          const originalHeader=dataColumns.map(j=>header[j]),originalRow=dataColumns.map(j=>row[j])
          for(let k=0;k<source.length-2;k++){
            if(!source[k].includes('|')||!same(cells(source[k]),originalHeader)||!divider(source[k+1]))continue
            for(let n=k+2;n<source.length&&source[n].includes('|');n++)if(same(cells(source[n]),originalRow))return true
          }
          return false
        })
        if(exactTables.length){
          const supportedIds=new Set(exactTables)
          rows.push('| '+row.map(cell=>prune(cell,supportedIds)).join(' | ')+' |')
          accept(exactTables,lines[i]);continue
        }
        // Multiple numbers can encode a time, subject identifier or other
        // conditioning variable. Require the original table rather than
        // verifying them independently and accidentally joining records.
        if(row.filter(c=>numbers(c).length).length>1){reject(i,lines[i]);continue}
        const cellSources=new Map<number,Set<number>>(),supportedIds=new Set<number>(),witnesses:Support[]=[]
        let valid=true
        for(const [j,cell] of row.entries()){
          const refs=idsFor(cell)
          const value=cell+(header[j]?.includes('%')&&!cell.includes('%')&&numbers(cell).length?'%':'')
          if(!numbers(value).length&&!numbers(header[j]??'').length)continue
          const checked=check([label,header[j],value].join(' '),refs.length?refs:sources,i)
          if(!checked){valid=false;continue}
          // Row labels and measurement headers must apply to this same
          // passage. A shared value alone cannot populate another entity's
          // cell or convert an observation into a conditional claim.
          const wanted=labels.flatMap(tableTerms).concat(tableTerms(header[j]??''))
          const matches=checked.support.passages.filter(p=>wanted.every(word=>p.tokens.has(word))&&tableLiteral(labels,header[j]??'',value,p))
          if(!matches.length){reject(i,lines[i]);valid=false;continue}
          const matchingIds=new Set(matches.map(p=>p.id))
          witnesses.push({passages:matches})
          cellSources.set(j,matchingIds)
          matchingIds.forEach(id=>supportedIds.add(id))
        }
        if(!valid)continue
        if(!cellSources.size){
          const checked=check(row.join(' '),ids,i)
          if(!checked)continue
          // Non-numeric rows are still assertions. Use complete original
          // cells; unlike prose, an arbitrary synthesized table cannot be
          // made truthful by inserting one quotation across several cells.
          if(!checked.support.passages.some(p=>literal(row.filter(c=>withoutReferences(c).trim()).join(' '),p))){
            reject(i,lines[i]);continue
          }
          witnesses.push(checked.support)
          checked.supportedIds.forEach(id=>supportedIds.add(id))
        }
        const clean=row.map((cell,j)=>prune(cell,cellSources.get(j)??supportedIds))
        rows.push('| '+clean.join(' | ')+' |')
        witnesses.forEach(recordDifferences)
        accept([...supportedIds],lines[i])
      }
      if(rows.length)output.push(line,lines[start+1],...rows)
      i--
      continue
    }
    const prefix=line.match(/^\s*(?:[-*+>] |\d+[.)]\s+)/u)?.[0]??''
    const accepted=claims(line.slice(prefix.length)).flatMap(claim=>{
      const ids=idsFor(claim)
      if(!withoutReferences(claim).match(/[\p{L}\p{N}]/u))return []
      const checked=check(claim,ids,i)
      if(!checked)return []
      const {support,disputed}=checked
      recordDifferences(support)
      if(disputed&&!support.groups){
        // When comparable passages disagree, attribute the remaining
        // statement as a source quotation instead of presenting one side
        // as an unqualified finding. The comparison follows the answer.
        discardedReferences+=ids.filter(id=>id!==disputed.id).length
        accept([disputed.id],disputed.text)
        return [quotePassage(disputed)]
      }
      const literalWitnesses=support.passages.filter(p=>literal(claim,p))
      if(!literalWitnesses.length){
        const witnesses=support.groups?support.groups.flatMap(ids=>{
          const p=support.passages.find(p=>ids.has(p.id));return p?[p]:[]
        }):support.passages.slice(0,1)
        // A substituted literal witness can preserve the evidence while
        // removing a model's reversed relation or unjustified implication.
        // Count discarded IDs using the actual published witnesses.
        const retained=new Set(witnesses.map(p=>p.id))
        discardedReferences+=ids.filter(id=>!retained.has(id)).length
        quoted++
        for(const witness of witnesses)accept([witness.id],witness.text)
        return [witnesses.map(quotePassage).join(' · ')]
      }
      const witnessed=new Set(literalWitnesses.map(p=>p.id))
      accept([...witnessed],claim)
      return [prune(claim,witnessed)]
    })
    if(accepted.length)output.push(prefix+accepted.join(' '))
  }
  // Titles and headings can carry unsupported conclusions just as body
  // sentences can. Topical labels remain free to organize the evidence.
  const bodyPages=idsFor(output.join('\n')).flatMap(id=>pages[id-1])
  function headingOK(heading:string){
    const claim=heading.replace(/^\s*#+\s+/u,'')
    const figures=numbers(claim)
    const assertion=/\b(?:is|are|was|were|always|never|causes?|proves?|guarantees?|confirms?|discovered|invented|founded|won)\b|(?:הוכיח|מוכיח|הוכחה|מבטיח|התגלה|המציא|נוסד|זכה|תמיד|לעולם)/iu.test(claim)
    if(!figures.length&&!assertion||bodyPages.some(p=>literal(claim,p)))return true
    for(const n of figures)unsupported.add(n)
    mark(claim,'omitted')
    return false
  }
  const titleOK=headingOK(title)
  const body=output.filter(line=>!/^\s*#+\s/u.test(line)||headingOK(line)).join('\n').trim()
  return {body,titleOK,supported,uncited,unsupported:[...unsupported],groups,rejected,discardedReferences,quoted,audit,
    conflicts:[...conflicts],disagreements:[...disagreements]}
}

export function conflictNotes(report:ReturnType<typeof evidenceReview>,locale:Locale){
  const sections=[{rows:report.conflicts,title:locale==='he'?'נתונים שונים במקורות':'Figures that differ across sources'},
    {rows:report.disagreements,title:locale==='he'?'ניסוחים מנוגדים במקורות':'Statements with opposite wording'}]
  return sections.filter(section=>section.rows.length).map(section=>'\n\n## '+section.title+'\n\n'+
    section.rows.map(quotes=>'- '+quotes.join(' · ')).join('\n')).join('')
}
