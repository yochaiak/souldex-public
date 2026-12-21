import {splitWords} from './dataExactScope'
import {authoredLawArguments,lawArgument,validPolynomialEvaluations,type ExactFraction} from './dataLawFraction'
import {legacyLawText,verifiedLegacyLawAcquisition,type LegacyLaw,type LawObservations} from './dataFractionalLawProof'
import {projectiveText,validProjectiveEvaluations,verifiedProjective,type ProjectiveRelation} from './dataProjectiveProof'
import type {DataReceipt} from './dataTypes'
import type {Locale} from './kinds'

type Law=LegacyLaw|ProjectiveRelation
export type CompositionObservation=LawObservations|{projectiveAnchors:string[][]}
export type LawOperand={turn:string,receipt:DataReceipt}
export type LawCompositionProof={version:1,owner:string,source:string,turn:string,fields:[string,string,string],
  operands:[LawOperand,LawOperand],arguments:string[],intermediates:(ExactFraction|null)[],values:(ExactFraction|null)[],
  poles:('first'|'second'|null)[],reused?:true}

// Require direction and the explicit intermediate column. Nothing in the
// data or in the column names may infer a connection between unrelated laws.
const english=/^(?:please )?compose (?:the )?(?:two )?(?:verified|exact) (?:relationships|relations|rules|formulas) from\s+/iu
const hebrew=/^הרכב(?:ו)? (?:את )?(?:שני )?ה?קשרים (?:ה)?(?:מאומתים|מדויקים) מ(?:ן?\s+|[־-])/u
const evaluations=/[.;]\s*(?:evaluate at|evaluate for|חשב(?:ו)? עבור|הערך(?:ו)? עבור)\s+/giu
export function lawCompositionRequest(question:string){
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim(),en=english.exec(q),prefix=en??hebrew.exec(q)
  if(!prefix)return
  const parts=splitWords(q.slice(prefix[0].length),evaluations)
  const first=splitWords(parts[0],en?/\s+(?:through|via)\s+/giu:/\s+דרך\s+/gu)
  const rest=first.length===2?splitWords(first[1],en?/\s+to\s+/giu:/\s+אל\s+/gu):[]
  const fields=[first[0],...rest]
  const args=authoredLawArguments(parts.length===2?parts[1].split(',').map(s=>s.trim()):[])
  return {fields,arguments:args.arguments,valid:q.length<=640&&parts.length<=2&&first.length===2&&rest.length===2&&fields.every(Boolean)&&args.valid&&
    (parts.length===1||!!args.arguments.length)}
}
export function lawCompositionEvaluation(question:string){
  const match=/^(?:evaluate (?:this|the) (?:composition|composed (?:relationship|relation|rule|formula)) at|חשב(?:ו)? (?:את )?(?:ה?קשר המורכב|ה?הרכבה) עבור)\s+(.+)$/iu.exec(question.trim().replace(/[.!?؟]+$/u,''))
  if(match)return authoredLawArguments(match[1].split(',').map(s=>s.trim()))
}

export function verifiedLawOperand(d:DataReceipt,owner:string,source:string):{relation:Law,observation:CompositionObservation}|undefined{
  const proof=d.verification
  if(proof?.lawComposition!==undefined||proof?.operations!==2||proof.sourceTables!==1||proof.relation||proof.foreignKey||
    proof.foreignReconciliation||proof.composition||proof.review||d.pendingReport||d.pendingReview||d.decision)return
  if(proof.projective!==undefined){
    const relation=verifiedProjective(d,owner,source)
    if(relation&&relation.reused===undefined)return {relation,observation:{projectiveAnchors:relation.anchors}}
    return
  }
  const legacy=verifiedLegacyLawAcquisition(d,owner,source)
  if(legacy)return {relation:legacy.relation,observation:legacy.observations}
}

export function fractionText(value:ExactFraction|null){return value===null?null:value[1]==='1'?value[0]:value.join('/')}
export function composedRows(p:LawCompositionProof){
  return p.arguments.map((arg,i)=>[arg,fractionText(p.intermediates[i]),fractionText(p.values[i])])
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
function validStage(relation:Law,arg:string,value:ExactFraction|null){
  return 'kind' in relation?validProjectiveEvaluations(relation.coefficients,[arg],[value]):
    value!==null&&validPolynomialEvaluations(relation.coefficients,[arg],[value])
}

export function verifiedLawComposition(d:DataReceipt,owner?:string,source?:string){
  try{return checked(d,owner,source)}catch{return}
}
function checked(d:DataReceipt,owner?:string,source?:string){
  const p=d.verification?.lawComposition,v=d.verification
  if(!p||p.version!==1||!owner||p.owner!==owner||typeof p.source!=='string'||!p.source||source&&p.source!==source||
    typeof p.turn!=='string'||!p.turn||!Array.isArray(p.fields)||p.fields.length!==3||new Set(p.fields).size!==3||
    !Array.isArray(p.operands)||p.operands.length!==2||!Array.isArray(p.arguments)||p.arguments.length>8||!p.arguments.every(lawArgument)||
    !Array.isArray(p.intermediates)||!Array.isArray(p.values)||!Array.isArray(p.poles)||p.intermediates.length!==p.arguments.length||
    p.values.length!==p.arguments.length||p.poles.length!==p.arguments.length||
    v?.affine||v?.polynomial||v?.projective||v?.relation||v?.foreignKey||v?.foreignReconciliation||v?.composition||
    !d.complete||d.limited||d.approximate||d.fallback||!d.version||!d.plan?.table||d.sql!==''||d.investigation||
    d.plan.kind!=='investigate'||d.plan.format!=='none'||d.plan.sql||d.plan.program||d.plan.join||d.plan.terms||d.plan.filters.length||
    d.plan.group.length||d.plan.metrics.length||
    d.citations?.length!==0||d.columns?.length!==3||d.matched!==String(p.arguments.length)||d.total!==d.matched||
    v?.sourceTables!==1||(p.reused===true?(!d.cached||v.operations!==0):p.reused!==undefined||v?.operations!==4))return
  const [first,second]=p.operands
  if(typeof first.turn!=='string'||!first.turn||typeof second.turn!=='string'||!second.turn||first.turn===second.turn||
    p.turn===first.turn||p.turn===second.turn)return
  const a=verifiedLawOperand(first.receipt,owner,p.source),b=verifiedLawOperand(second.receipt,owner,p.source)
  if(!a||!b||a.relation.acquiredTurn!==first.turn||b.relation.acquiredTurn!==second.turn||
    a.relation.input!==p.fields[0]||a.relation.output!==p.fields[1]||b.relation.input!==p.fields[1]||b.relation.output!==p.fields[2]||
    first.receipt.version!==d.version||second.receipt.version!==d.version||first.receipt.plan.table!==d.plan.table||second.receipt.plan.table!==d.plan.table||
    !same(first.receipt.sources,d.sources)||!same(second.receipt.sources,d.sources)||!same(first.receipt.counts,d.counts)||!same(second.receipt.counts,d.counts)||
    !same(d.rows,composedRows(p)))return
  for(let i=0;i<p.arguments.length;i++){
    const middle=p.intermediates[i],value=p.values[i]
    if(!validStage(a.relation,p.arguments[i],middle))return
    if(middle===null){if(value!==null||p.poles[i]!=='first')return}
    else if(!validStage(b.relation,fractionText(middle)!,value)||p.poles[i]!== (value===null?'second':null))return
  }
  return {proof:p,first:a.relation,second:b.relation}
}
export type VerifiedLawComposition=NonNullable<ReturnType<typeof verifiedLawComposition>>
export function lawCompositionWarning(d:DataReceipt,locale:Locale,owner?:string){
  if(d.verification?.lawComposition!==undefined&&!verifiedLawComposition(d,owner))return locale==='he'?
    'הראיות להרכבת הקשרים המתמטיים השמורה אינן זמינות. בקשו ללמוד שוב את שני הקשרים מהמקור.':
    'The saved mathematical composition evidence is unavailable. Ask to learn both relationships again from the source.'
}
export function compositionPole(p:LawCompositionProof,row:number,locale:Locale){
  const first=p.poles[row]==='first'
  return locale==='he'?(first?'לא מוגדר (מכנה אפס בקשר הראשון)':'לא מוגדר (מכנה אפס בקשר השני)'):
    (first?'undefined (first relationship: zero denominator)':'undefined (second relationship: zero denominator)')
}
export function compositionColumns(fields:[string,string,string],locale:Locale){
  const he=locale==='he'
  return fields.map((name,i)=>`${name} · ${(he?['קלט היפותטי','תוצאת ביניים','תוצאה מותנית']:['hypothetical input','intermediate result','conditional result'])[i]}`)
}
export function compositionTable(p:LawCompositionProof,locale:Locale){
  return {columns:compositionColumns(p.fields,locale),rows:composedRows(p)}
}
export function compositionText(composition:VerifiedLawComposition,locale:Locale){
  const {proof:p,first,second}=composition,t=(en:string,he:string)=>locale==='he'?he:en
  const equation=(law:Law)=>('kind' in law?projectiveText(law,locale):legacyLawText(law,[],[],locale)).split('\n\n')[0]
  const label=(s:string)=>s.replace(/[\[\]<>*_#~|`\\]/gu,' ').slice(0,128)
  const [x,y,z]=p.fields.map(label)
  const source=p.reused?t(`Reused both exact relationships, each verified on all ${first.population} source rows. Source version and access were checked again.`,
    `נעשה שימוש חוזר בשני הקשרים המדויקים שאומתו כל אחד בכל ${first.population} שורות המקור. גרסת המקור וההרשאות נבדקו שוב.`):
    t(`Both exact relationships were independently verified on all ${first.population} source rows.`,
      `שני הקשרים המדויקים אומתו באופן עצמאי בכל ${first.population} שורות המקור.`)
  const conditional=t('The following is a conditional sequential calculation. An undefined intermediate value also makes the final value undefined. The hypothetical values have only been evaluated under the learned laws.',
    'זהו חישוב מותנה בשני שלבים. תוצאת ביניים שאינה מוגדרת גוררת תוצאה סופית שאינה מוגדרת. הערכים ההיפותטיים חושבו לפי הקשרים שנלמדו.')
  return [t('First relationship','הקשר הראשון')+' · '+equation(first),t('Second relationship','הקשר השני')+' · '+equation(second),source+' '+conditional,
    ...composedRows(p).map(([arg,middle,value],i)=>`${x} = ${arg} → ${y} = **${middle??compositionPole(p,i,locale)}** → ${z} = **${value??compositionPole(p,i,locale)}**`)].join('\n\n')
}
