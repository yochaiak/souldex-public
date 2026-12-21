import {quote} from './dataExactScope'
import {exactI128,fractionRows,polynomialDegree,polynomialTerms,validPolynomialEvaluations,type ExactFraction} from './dataLawFraction'
import type {DataReceipt} from './dataTypes'
import type {Locale} from './kinds'

type Proof=NonNullable<DataReceipt['verification']>
export type LegacyLaw=NonNullable<Proof['affine']|Proof['polynomial']>
export type LawObservations={moments:string[]}|{anchors:string[][]}
export type FractionalLawEvaluation={version:1,owner:string,source:string,observations:LawObservations,
  arguments:string[],values:ExactFraction[]}
type FractionalLaw=LegacyLaw&{evaluation:FractionalLawEvaluation}
const whole=/^(?:0|[1-9]\d{0,38})$/u
const count=(v:unknown):v is string=>typeof v==='string'&&whole.test(v)
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

// Preserve the ordinary population proof SQL for both integer and rational
// hypothetical evaluation. Source values still have to be exact integers.
export function polynomialExpressions(input:string,output:string,coef:string[],discovery:boolean){
  const cast=(s:string)=>`CAST(${s} AS HUGEINT)`
  const x=cast(quote(input)),y=cast(quote(output)),[a,b,c,d]=polynomialTerms(coef).map(String)
  const parameter=(n:string)=>cast(`'${n}'`)
  const formula=a==='0'?(discovery&&b==='0'?parameter(c):`${parameter(b)} * ${x} + ${parameter(c)}`):
    `(${parameter(a)} * ${x} + ${parameter(b)}) * ${x} + ${parameter(c)}`
  const integral=`${quote(input)} = ${x} AND ${quote(output)} = ${y}`
  const equality=`${parameter(d)} * ${y} = ${formula}`
  return ['count(*)',`count(*) FILTER (WHERE ${integral})`,`count(*) FILTER (WHERE ${integral} AND ${equality})`,
    ...(discovery?[`count(DISTINCT ${x})`]:[])]
}

function evidenceRows(r:LegacyLaw,observed:LawObservations):string[][]|undefined{
  if(!observed||Object.keys(observed).length!==1)return
  if('degree' in r&&'anchors' in observed){
    const anchors=observed.anchors
    if(!Array.isArray(anchors)||anchors.length!==4||!anchors.every(row=>Array.isArray(row)&&row.length===2&&row.every(exactI128))||
      new Set(anchors.map(row=>row[0])).size!==4||!validPolynomialEvaluations(r.coefficients,anchors.map(row=>row[0]),anchors.map(row=>[row[1],'1'])))return
    return anchors
  }
  if('degree' in r||!('moments' in observed)||!Array.isArray(observed.moments)||observed.moments.length!==6||!observed.moments.every(exactI128)||
    observed.moments[0]!==r.population)return
  const [n,sx,sy,sxx,sxy,syy]=observed.moments.map(BigInt),[a,b,d]=r.coefficients.map(BigInt)
  if(n*sxx<=sx*sx||n*syy<sy*sy||d*sy!==a*sx+b*n||d*sxy!==a*sxx+b*sx||d*syy!==a*sxy+b*sy)return
  return [[r.population,r.population,r.population,r.distinctInputs,...observed.moments.slice(1)]]
}

export function hasFractionalLaw(d:DataReceipt|undefined){
  return d?.verification?.affine?.evaluation!==undefined||d?.verification?.polynomial?.evaluation!==undefined
}

export function verifiedFractionalLaw(d:DataReceipt,owner?:string,source?:string):FractionalLaw|undefined{
  try{return checked(d,owner,source)}catch{return}
}
function validLegacyReceipt(d:DataReceipt,r:LegacyLaw){
  const proof=d.verification
  if(r.version!==1||proof?.projective!==undefined||proof?.lawComposition!==undefined||proof?.affine&&proof?.polynomial||
    typeof r.input!=='string'||typeof r.output!=='string'||!r.input||!r.output||r.input===r.output||
    r.input.length>128||r.output.length>128||/[\p{C}]/u.test(r.input+r.output)||!count(r.population)||!count(r.distinctInputs)||
    BigInt(r.distinctInputs)<('degree' in r?4n:3n)||BigInt(r.distinctInputs)>BigInt(r.population)||
    !Array.isArray(r.coefficients)||r.coefficients.length!==('degree' in r?4:3)||!r.coefficients.every(exactI128)||
    BigInt(r.coefficients.at(-1)!)<=0n||('degree' in r&&r.degree!==polynomialDegree(r.coefficients))||!d.complete||d.limited||d.approximate||d.fallback||
    !d.version||!/^t\d+(?:_\d+)?$/u.test(d.plan?.table??'')||d.counts?.length!==1||d.counts[0].id!==d.plan.table||
    d.counts[0].rows!==r.population||d.sources?.length!==1||typeof d.sources[0]!=='string'||!d.sources[0]||d.citations?.length!==0)return false
  return true
}
function validAcquisitionRows(d:DataReceipt,r:LegacyLaw,observations:string[][]){
  if(r.reused!==undefined)return false
  const steps=d.investigation?.steps,summary=[r.population,r.population,r.population,...('degree' in r?[r.distinctInputs]:[])]
  const columns=(n:number)=>Array.from({length:n},(_,i)=>'v'+(i+1))
  const expectedSql='SELECT '+polynomialExpressions(r.input,r.output,r.coefficients,'degree' in r).map((v,i)=>`${v} AS v${i+1}`).join(', ')+' FROM '+d.plan.table
  return !!steps&&steps.length===2&&d.plan.sql===expectedSql&&d.sql===steps[1].sql&&!!steps[0].sql&&!!steps[1].sql&&
    same(steps[0].columns,columns(observations[0].length))&&same(steps[0].rows,observations)&&steps[0].total===String(observations.length)&&
    same(steps[1].columns,columns(summary.length))&&same(steps[1].rows,[summary])&&steps[1].total==='1'&&
    same(d.rows,[summary])&&same(d.columns,steps[1].columns)&&d.matched==='1'&&d.total==='1'&&
    !steps.some(step=>step.approximate||step.limited||step.preview||!same(step.counts,d.counts)||!same(step.sources,d.sources))
}

// A compound operation may use earlier ordinary integer receipts, but it
// must independently check their original moments/anchors and whole-source
// native proof before using the acquired coefficients.
export function verifiedLegacyLawAcquisition(d:DataReceipt,owner:string,source:string){
  try{
    const r=d.verification?.affine??d.verification?.polynomial,initial=d.investigation?.steps[0]
    if(!r||!initial||!validLegacyReceipt(d,r)||r.reused!==undefined||
      r.evaluation!==undefined&&!verifiedFractionalLaw(d,owner,source))return
    const observed:LawObservations='degree' in r?{anchors:initial.rows as string[][]}:
      {moments:[initial.rows[0][1],...initial.rows[0].slice(4)] as string[]}
    const observations=evidenceRows(r,observed)
    if(observations&&validAcquisitionRows(d,r,observations))return {relation:r,observations:observed}
  }catch{return}
}

function checked(d:DataReceipt,owner?:string,source?:string):FractionalLaw|undefined{
  const proof=d.verification,r=proof?.affine??proof?.polynomial,e=r?.evaluation
  if(!r||!e||!validLegacyReceipt(d,r)||e.version!==1||!owner||e.owner!==owner||typeof e.source!=='string'||!e.source||
    source&&e.source!==source||typeof r.acquiredTurn!=='string'||!r.acquiredTurn||!Array.isArray(e.arguments)||
    !e.arguments.some(arg=>typeof arg==='string'&&arg.includes('/'))||!validPolynomialEvaluations(r.coefficients,e.arguments,e.values))return
  const observations=evidenceRows(r,e.observations)
  if(!observations)return
  if(r.reused===true){
    if(!d.cached||d.sql!==''||d.investigation?.steps.length||proof?.operations!==0||d.columns?.length!==2||
      d.matched!==String(e.arguments.length)||d.total!==d.matched||!same(d.rows,fractionRows(e.arguments,e.values)))return
  }else if(!validAcquisitionRows(d,r,observations))return
  return {...r,evaluation:e}
}

export function fractionalLawWarning(d:DataReceipt,locale:Locale,owner?:string){
  if(hasFractionalLaw(d)&&!verifiedFractionalLaw(d,owner))return locale==='he'?
    'הראיות לקשר המתמטי השמור אינן זמינות. בקשו ללמוד אותו שוב מהמקור.':
    'The saved mathematical relationship evidence is unavailable. Ask to learn it again from the source.'
}

export function legacyLawText(relation:LegacyLaw,args:string[],values:ExactFraction[],locale:Locale,reused=false){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const label=(s:string)=>s.replace(/[\[\]<>*_#~|`\\]/gu,' ').slice(0,128)
  const [a,b,c,d]=polynomialTerms(relation.coefficients),x=label(relation.input),y=label(relation.output)
  const operand=a!==0n?`${a} × ${x}²${b<0n?' − '+(-b):' + '+b} × ${x}${c<0n?' − '+(-c):' + '+c}`:
    b===0n&&'degree' in relation?String(c):`${b} × ${x}${c<0n?' − '+(-c):' + '+c}`
  const equation=y+' = '+(d===1n?operand:`(${operand}) / ${d}`)
  const source=reused?t(`Reused the relationship verified on all ${relation.population} source rows. The source version and access were checked again.`,
    `נעשה שימוש חוזר בקשר שאומת על כל ${relation.population} שורות המקור. גרסת המקור וההרשאות נבדקו שוב.`):
    t(`Verified on all ${relation.population} rows (${relation.distinctInputs} distinct input values).`,
      `אומת על כל ${relation.population} השורות (${relation.distinctInputs} ערכי קלט שונים).`)
  const conditional=t('Evaluations apply the learned equation conditionally; they do not establish the relation on new source rows.',
    'החישובים מיישמים את המשוואה שנלמדה בתנאי שהיא מתקיימת, ואינם מאמתים אותה בשורות מקור חדשות.')
  const discovered='degree' in relation?t(`Discovered the simplest matching rule among constant, linear and quadratic equations (degree ${relation.degree}).`,
    `נמצא הקשר הפשוט ביותר המתאים מבין משוואות קבועות, ליניאריות וריבועיות (מעלה ${relation.degree}).`):''
  const evaluations=values.map(([p,q],i)=>`${x} = ${args[i]} → ${y} = **${q==='1'?p:p+'/'+q}**`)
  return [`**${equation}**`,discovered,source+' '+conditional,...evaluations].filter(Boolean).join('\n\n')
}

export function fractionalLawText(r:FractionalLaw,locale:Locale){
  return legacyLawText(r,r.evaluation.arguments,r.evaluation.values,locale,r.reused===true)
}
export function fractionalLawTable(r:FractionalLaw,locale:Locale){
  const he=locale==='he'
  return {columns:[`${r.input} · ${he?'קלט היפותטי':'hypothetical input'}`,`${r.output} · ${he?'תוצאה מותנית':'conditional result'}`],
    rows:fractionRows(r.evaluation.arguments,r.evaluation.values)}
}
