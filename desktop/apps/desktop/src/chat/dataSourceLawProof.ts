import {splitWords} from './dataExactScope'
import {authoredLawArguments,exactFraction,exactGcd,lawArgument,normalizeLawArgument,validPolynomialEvaluations,type ExactFraction} from './dataLawFraction'
import {fractionText,verifiedLawOperand,type LawOperand} from './dataLawComposition'
import {legacyLawText,type LegacyLaw} from './dataFractionalLawProof'
import {projectiveText,validProjectiveEvaluations,type ProjectiveRelation} from './dataProjectiveProof'
import type {DataReceipt,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'

type Law=LegacyLaw|ProjectiveRelation
export type SourceBinding={id:string,version:string,name:string}
export type DualLawScope=[SourceBinding,SourceBinding]
export type SourceLawProof={version:1,owner:string,scope:DualLawScope,source:string,turn:string,receipt:DataReceipt}
export type CoordinateMapping={multiplier:string,offset:string}
export type SourceLawOperand=LawOperand&{source:string}
export type CrossSourceLawProof={version:1,owner:string,scope:DualLawScope,turn:string,fields:[string,string,string,string],
  mapping:CoordinateMapping,operands:[SourceLawOperand,SourceLawOperand],arguments:string[],intermediates:(ExactFraction|null)[],
  mapped:(ExactFraction|null)[],values:(ExactFraction|null)[],poles:('first'|'second'|null)[],reused?:true}

const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
const usableName=(name:unknown):name is string=>typeof name==='string'&&!!name&&name.length<=256&&!/[\p{C}]/u.test(name)
function validScope(value:unknown):value is DualLawScope{
  return Array.isArray(value)&&value.length===2&&value.every(v=>v&&/^[a-f0-9]{32}$/u.test(v.id)&&/^[a-f0-9]{64}$/u.test(v.version)&&usableName(v.name))&&
    value[0].id!==value[1].id&&value[0].name!==value[1].name
}
export function dualLawScope(refs:DatasetRef[]):DualLawScope|undefined{
  if(refs.length!==2||refs.some(ref=>ref.files!==1||ref.live||ref.skipped))return
  const scope=refs.map(({id,version,name})=>({id,version,name}))
  if(validScope(scope))return scope
}
export function dualVersion(scope:DualLawScope){return scope.map(binding=>binding.version).join(':')}

// The qualifier names an exact selected source chip, not a guessed table
// name or an arbitrary path. Quoting allows spaces and literal conjunctions.
export function sourceLawSegment(question:string){
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim()
  const suffix=/\s+(?:in source|במקור)\s+(?:"((?:[^"]|"")+?)"|“([^”]+)”)$/iu.exec(q)
  if(!suffix)return
  const name=(suffix[1]??suffix[2]).replaceAll('""','"')
  return {name,base:q.slice(0,suffix.index),valid:q.length<=640&&usableName(name)}
}

const crossEn=/^(?:please )?compose (?:the )?(?:two )?verified source relationships from\s+/iu
const crossHe=/^הרכב(?:ו)? (?:את )?(?:שני )?ה?קשרים (?:ה)?מאומתים משני המקורות מ(?:ן?\s+|[־-])/u
const evaluateAt=/[.;]\s*(?:evaluate at|evaluate for|חשב(?:ו)? עבור|הערך(?:ו)? עבור)\s+/giu
export function crossSourceLawRequest(question:string){
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim(),en=crossEn.exec(q),prefix=en??crossHe.exec(q)
  if(!prefix)return
  const parts=splitWords(q.slice(prefix[0].length),evaluateAt),mapping=splitWords(parts[0],en?/;\s*map with multiplier\s+/giu:/;\s*מכפיל\s+/gu)
  const first=splitWords(mapping[0],en?/\s+through\s+/giu:/\s+דרך\s+/gu)
  const middle=first.length===2?splitWords(first[1],en?/\s+mapped to\s+/giu:/\s+מופה אל\s+/gu):[]
  const last=middle.length===2?splitWords(middle[1],en?/\s+to\s+/giu:/\s+עד\s+/gu):[]
  const fields=[first[0],middle[0]??'',...last]
  const coefficients=mapping.length===2?splitWords(mapping[1],en?/\s+and offset\s+/giu:/\s+והיסט\s+/gu):[]
  const multiplier=normalizeLawArgument(coefficients[0]??''),offset=normalizeLawArgument(coefficients[1]??'')
  const args=authoredLawArguments(parts.length===2?parts[1].split(',').map(s=>s.trim()):[])
  const valid=q.length<=640&&parts.length<=2&&mapping.length===2&&first.length===2&&middle.length===2&&last.length===2&&fields.every(Boolean)&&
    coefficients.length===2&&multiplier!==undefined&&multiplier!=='0'&&offset!==undefined&&args.valid&&(parts.length===1||!!args.arguments.length)
  return {fields,mapping:{multiplier:multiplier??'',offset:offset??''},arguments:args.arguments,valid}
}
export function crossSourceLawEvaluation(question:string){
  const m=/^(?:evaluate (?:this|the) source composition at|חשב(?:ו)? (?:את )?הרכבת המקורות עבור)\s+(.+)$/iu.exec(question.trim().replace(/[.!?؟]+$/u,''))
  return m?authoredLawArguments(m[1].split(',').map(x=>x.trim())):undefined
}

function validMapping(mapping:CoordinateMapping){
  return !!mapping&&!!lawArgument(mapping.multiplier)&&mapping.multiplier!=='0'&&!!lawArgument(mapping.offset)
}
// The conversion is authored by the user. Compute it exactly with bounded
// BigInt operands and reduce before imposing the native coordinate width.
export function mapCoordinate(value:ExactFraction,mapping:CoordinateMapping):ExactFraction|undefined{
  const m=lawArgument(mapping.multiplier),b=lawArgument(mapping.offset)
  if(!m||!b||m[0]===0n||!exactFraction(value))return
  const [p,q]=value.map(BigInt)
  let n=m[0]*p*b[1]+b[0]*m[1]*q,d=m[1]*q*b[1]
  const g=exactGcd(n,d);n/=g;d/=g
  const result=[String(n),String(d)]
  if(exactFraction(result))return result
}
function exactMapping(value:ExactFraction,mapped:ExactFraction|null,mapping:CoordinateMapping){
  const m=lawArgument(mapping.multiplier),b=lawArgument(mapping.offset)
  if(!m||!b||!exactFraction(value)||!exactFraction(mapped))return false
  const [p,q]=value.map(BigInt),[u,v]=mapped.map(BigInt)
  return u*m[1]*q*b[1]===v*(m[0]*p*b[1]+b[0]*m[1]*q)
}
function exactStage(law:Law,arg:string,value:ExactFraction|null){
  return 'kind' in law?validProjectiveEvaluations(law.coefficients,[arg],[value]):value!==null&&validPolynomialEvaluations(law.coefficients,[arg],[value])
}

function validOuter(d:DataReceipt,scope:DualLawScope){
  const v=d.verification
  return d.version===dualVersion(scope)&&d.complete&&!d.limited&&!d.approximate&&!d.fallback&&d.sql===''&&!d.investigation&&
    d.counts===undefined&&d.citations?.length===0&&d.parameters?.length===0&&d.plan?.kind==='investigate'&&d.plan.format==='none'&&d.plan.table===''&&
    !d.plan.sql&&!d.plan.program&&!d.plan.join&&!d.plan.terms&&!d.plan.filters.length&&!d.plan.group.length&&!d.plan.metrics.length&&
    !v?.affine&&!v?.polynomial&&!v?.projective&&!v?.lawComposition&&!v?.foreignKey&&!v?.foreignReconciliation&&!v?.relation&&!v?.composition
}

function verifiedSourceOperand(operand:SourceLawOperand,owner:string,scope:DualLawScope){
  const binding=scope.find(source=>source.id===operand.source)
  if(!binding||operand.receipt.verification?.sourceLaw!==undefined||operand.receipt.verification?.crossSourceLaw!==undefined||operand.receipt.version!==binding.version||typeof operand.turn!=='string'||!operand.turn)return
  const source=verifiedLawOperand(operand.receipt,owner,binding.id)
  if(!source||source.relation.acquiredTurn!==operand.turn||('kind' in source.relation?source.relation.arguments.length!==0:source.relation.evaluation!==undefined))return
  return {...source,binding}
}
export function verifiedSourceLaw(d:DataReceipt,owner?:string,current?:DualLawScope){
  try{
    const p=d.verification?.sourceLaw
    if(!p||p.version!==1||!owner||p.owner!==owner||!validScope(p.scope)||current&&!equal(p.scope,current)||
      d.verification?.crossSourceLaw!==undefined||!validOuter(d,p.scope)||d.verification?.operations!==2||d.verification.sourceTables!==1||
      d.rows.length!==0||d.columns.length!==0||d.total!=='0'||d.matched!=='0')return
    const operand=verifiedSourceOperand({source:p.source,turn:p.turn,receipt:p.receipt},owner,p.scope)
    if(operand&&equal(p.receipt.sources,d.sources))return {proof:p,...operand}
  }catch{return}
}

export function crossSourceRows(p:CrossSourceLawProof){
  return p.arguments.map((arg,i)=>[arg,fractionText(p.intermediates[i]),fractionText(p.mapped[i]),fractionText(p.values[i])])
}
export function verifiedCrossSourceLaw(d:DataReceipt,owner?:string,current?:DualLawScope){
  try{
    const p=d.verification?.crossSourceLaw,v=d.verification
    if(!p||p.version!==1||!owner||p.owner!==owner||!validScope(p.scope)||current&&!equal(p.scope,current)||v?.sourceLaw!==undefined||!validOuter(d,p.scope)||
      typeof p.turn!=='string'||!p.turn||!Array.isArray(p.fields)||p.fields.length!==4||!validMapping(p.mapping)||!Array.isArray(p.operands)||p.operands.length!==2||
      !Array.isArray(p.arguments)||p.arguments.length>8||!p.arguments.every(lawArgument)||!Array.isArray(p.intermediates)||!Array.isArray(p.mapped)||
      !Array.isArray(p.values)||!Array.isArray(p.poles)||[p.intermediates,p.mapped,p.values,p.poles].some(values=>values.length!==p.arguments.length)||
      d.columns.length!==4||d.matched!==String(p.arguments.length)||d.total!==d.matched||v?.sourceTables!==2||
      (p.reused===true?(!d.cached||v.operations!==0):p.reused!==undefined||v?.operations!==4))return
    const [a,b]=p.operands
    if(a.source===b.source||a.turn===b.turn||p.turn===a.turn||p.turn===b.turn)return
    const first=verifiedSourceOperand(a,owner,p.scope),second=verifiedSourceOperand(b,owner,p.scope)
    if(!first||!second||!equal(p.fields,[first.relation.input,first.relation.output,second.relation.input,second.relation.output])||
      !equal(d.sources,[...a.receipt.sources,...b.receipt.sources])||!equal(d.rows,crossSourceRows(p)))return
    for(let i=0;i<p.arguments.length;i++){
      const mid=p.intermediates[i],mapped=p.mapped[i],value=p.values[i]
      if(!exactStage(first.relation,p.arguments[i],mid))return
      if(mid===null){if(mapped!==null||value!==null||p.poles[i]!=='first')return}
      else if(!exactMapping(mid,mapped,p.mapping)||mapped===null||!exactStage(second.relation,fractionText(mapped)!,value)||p.poles[i]!== (value===null?'second':null))return
    }
    return {proof:p,first,second}
  }catch{return}
}
export type VerifiedSourceLaw=NonNullable<ReturnType<typeof verifiedSourceLaw>>
export type VerifiedCrossSourceLaw=NonNullable<ReturnType<typeof verifiedCrossSourceLaw>>
export function hasSourceLaw(d:DataReceipt|undefined){return d?.verification?.sourceLaw!==undefined||d?.verification?.crossSourceLaw!==undefined}
export function sourceLawWarning(d:DataReceipt,locale:Locale,owner?:string){
  if(hasSourceLaw(d)&&!verifiedSourceLaw(d,owner)&&!verifiedCrossSourceLaw(d,owner))return locale==='he'?
    'הראיות לקשרים המתמטיים במקורות השמורים אינן זמינות. בקשו ללמוד שוב את הקשרים משני המקורות.':
    'The saved source relationship evidence is unavailable. Ask to learn the relationships again from both sources.'
}

const label=(s:string)=>s.replace(/[\[\]<>*_#~|`\\]/gu,' ').slice(0,256)
const equation=(law:Law,locale:Locale)=>('kind' in law?projectiveText(law,locale):legacyLawText(law,[],[],locale)).split('\n\n')[0]
export function sourceLawText(v:VerifiedSourceLaw,locale:Locale){
  const t=(en:string,he:string)=>locale==='he'?he:en
  return [equation(v.relation,locale),t(`Verified on all ${v.relation.population} rows in selected source ${label(v.binding.name)} (${v.relation.distinctInputs} distinct inputs).`,
    `אומת בכל ${v.relation.population} השורות במקור שנבחר ${label(v.binding.name)} (${v.relation.distinctInputs} ערכי קלט שונים).`),
    t('Learn the second explicit source relationship, then supply the coordinate conversion to compose them.',
      'למדו את הקשר המפורש במקור השני ולאחר מכן הגדירו את המרת ערכי הביניים כדי להרכיב ביניהם.')].join('\n\n')
}
export function crossSourceColumns(fields:CrossSourceLawProof['fields'],locale:Locale){
  return fields.map((name,i)=>`${name} · ${(locale==='he'?['קלט היפותטי','פלט המקור הראשון','ערך ביניים לאחר המרה','פלט מותנה']:['hypothetical input','first source output','mapped intermediate','conditional output'])[i]}`)
}
export function crossSourcePole(p:CrossSourceLawProof,row:number,locale:Locale){
  return locale==='he'?(p.poles[row]==='first'?'לא מוגדר (מכנה אפס בקשר הראשון)':'לא מוגדר (מכנה אפס בקשר השני)'):
    (p.poles[row]==='first'?'undefined (first relationship: zero denominator)':'undefined (second relationship: zero denominator)')
}
export function crossSourceTable(p:CrossSourceLawProof,locale:Locale){return {columns:crossSourceColumns(p.fields,locale),rows:crossSourceRows(p)}}
export function crossSourceText(v:VerifiedCrossSourceLaw,locale:Locale){
  const {proof:p,first,second}=v,t=(en:string,he:string)=>locale==='he'?he:en,[x,y,u,z]=p.fields.map(label)
  const source=(entry:typeof first)=>t(`${label(entry.binding.name)} · verified on all ${entry.relation.population} source rows.`,
    `${label(entry.binding.name)} · אומת בכל ${entry.relation.population} שורות המקור.`)
  return [t('First verified relationship','הקשר הראשון שאומת')+' · '+source(first)+'\n\n'+equation(first.relation,locale),
    t('Second verified relationship','הקשר השני שאומת')+' · '+source(second)+'\n\n'+equation(second.relation,locale),
    `**${u} = (${p.mapping.multiplier}) × ${y} + (${p.mapping.offset})**`,
    t('Applied the coordinate conversion you specified. The conversion is an authored mathematical assumption; each source independently certifies its own relationship. Both source versions and permissions were checked. The following evaluations are conditional.',
      'בוצעה המרת ערכי הביניים שהגדרתם. ההמרה היא הנחה מתמטית שנמסרה בבקשה, וכל מקור מאמת בנפרד את הקשר שלו. שתי גרסאות המקור וההרשאות נבדקו. החישובים הבאים מותנים.'),
    ...crossSourceRows(p).map(([arg,mid,mapped,value],i)=>`${x} = ${arg} → ${y} = **${mid??crossSourcePole(p,i,locale)}** → ${u} = **${mapped??crossSourcePole(p,i,locale)}** → ${z} = **${value??crossSourcePole(p,i,locale)}**`)].join('\n\n')
}
