import {quote} from './dataExactScope'
import {exactFraction,exactGcd,exactI128,fractionRows,lawArgument} from './dataLawFraction'
import type {DataReceipt} from './dataTypes'
import type {Locale} from './kinds'

export type ProjectiveRelation=NonNullable<NonNullable<DataReceipt['verification']>['projective']>
const low=-(1n<<127n)
const whole=/^(?:0|[1-9]\d{0,38})$/u
const count=(v:unknown):v is string=>typeof v==='string'&&whole.test(v)
export function validProjectiveCoefficients(coef:unknown):coef is ProjectiveRelation['coefficients']{
  if(!Array.isArray(coef)||coef.length!==4||!coef.every(exactI128))return false
  const [a,b,c,d]=coef.map(BigInt)
  const leading=[a,b,c,d].find(n=>n!==0n)??0n
  // The portable primitive matrix fixes the first nonzero coefficient's
  // sign except when negation of i128::MIN has no representable orientation.
  return c!==0n&&a*d!==b*c&&[a,b,c,d].reduce(exactGcd,0n)===1n&&
    ([a,b,c,d].includes(low)||leading>0n)
}
function projectiveTerms(coef:ProjectiveRelation['coefficients'],n:bigint,q:bigint){
  const [a,b,c,d]=coef.map(BigInt)
  return {num:a*n+b*q,den:c*n+d*q}
}
export function validProjectiveAnchors(coef:ProjectiveRelation['coefficients'],anchors:unknown):anchors is ProjectiveRelation['anchors']{
  return Array.isArray(anchors)&&anchors.length===4&&anchors.every(pair=>{
    if(!Array.isArray(pair)||pair.length!==2||!pair.every(exactI128))return false
    const {num,den}=projectiveTerms(coef,BigInt(pair[0]),1n)
    return den!==0n&&BigInt(pair[1])*den===num
  })&&
    new Set(anchors.map(pair=>pair[0])).size===4
}
export function validProjectiveEvaluations(coef:ProjectiveRelation['coefficients'],args:unknown,values:unknown):values is ProjectiveRelation['values']{
  return Array.isArray(args)&&args.length<=8&&Array.isArray(values)&&values.length===args.length&&
    values.every((v,i)=>{
      const pair=lawArgument(args[i])
      if(!pair)return false
      const {num,den}=projectiveTerms(coef,...pair)
      if(den===0n)return v===null
      if(!exactFraction(v))return false
      const [p,q]=v.map(BigInt)
      return p*den===q*num
    })
}
export function projectiveRows(args:string[],values:ProjectiveRelation['values']){
  return fractionRows(args,values)
}
export function projectiveExpressions(input:string,output:string,coef:ProjectiveRelation['coefficients']){
  const cast=(s:string)=>`CAST(${s} AS HUGEINT)`
  const x=cast(quote(input)),y=cast(quote(output)),[a,b,c,d]=coef.map(n=>cast(`'${n}'`))
  const integral=`${quote(input)} = ${x} AND ${quote(output)} = ${y}`
  const den=`(${c} * ${x} + ${d})`,num=`(${a} * ${x} + ${b})`
  return ['count(*)',`count(*) FILTER (WHERE ${integral})`,
    `count(*) FILTER (WHERE ${integral} AND ${den} <> 0)`,
    `count(*) FILTER (WHERE ${integral} AND ${den} <> 0 AND ${y} * ${den} = ${num})`,`count(DISTINCT ${x})`]
}
export function projectiveAnchorSql(input:string,output:string,table:string){
  const x=`CAST(${quote(input)} AS HUGEINT)`,y=`CAST(${quote(output)} AS HUGEINT)`
  return `SELECT ${x} AS v1, min(${y}) AS v2 FROM ${table} WHERE ${quote(input)} = ${x} AND ${quote(output)} = ${y} GROUP BY ${x} ORDER BY ${x} LIMIT 4`
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
// Historical display checks internal consistency. Only a fresh native read
// (or the current renderer's retained proof and grant checks) authorizes reuse.
export function verifiedProjective(d:DataReceipt,owner?:string,source?:string):ProjectiveRelation|undefined{
  try{return checkedProjective(d,owner,source)}catch{return}
}
function checkedProjective(d:DataReceipt,owner?:string,source?:string):ProjectiveRelation|undefined{
  const r=d.verification?.projective
  if(!r||r.version!==1||r.kind!=='mobius'||d.verification?.affine||d.verification?.polynomial||d.verification?.lawComposition!==undefined||
    typeof r.owner!=='string'||!r.owner||!owner||r.owner!==owner||typeof r.source!=='string'||!r.source||source&&r.source!==source||
    typeof r.acquiredTurn!=='string'||!r.acquiredTurn||typeof r.input!=='string'||typeof r.output!=='string'||!r.input||!r.output||r.input===r.output||
    r.input.length>128||r.output.length>128||/[\p{C}]/u.test(r.input+r.output)||!count(r.population)||!count(r.distinctInputs)||
    BigInt(r.distinctInputs)<4n||BigInt(r.distinctInputs)>BigInt(r.population)||!validProjectiveCoefficients(r.coefficients)||
    !validProjectiveAnchors(r.coefficients,r.anchors)||!validProjectiveEvaluations(r.coefficients,r.arguments,r.values)||
    !d.complete||d.limited||d.approximate||d.fallback||!d.version||!/^t\d+(?:_\d+)?$/u.test(d.plan?.table??'')||
    d.counts?.length!==1||d.counts[0].id!==d.plan.table||d.counts[0].rows!==r.population||d.sources?.length!==1||
    typeof d.sources[0]!=='string'||!d.sources[0]||d.citations?.length!==0)return
  if(r.reused===true){
    if(!d.cached||d.sql!==''||d.investigation?.steps.length||d.verification?.operations!==0||d.columns?.length!==2||
      d.matched!==String(r.arguments.length)||d.total!==d.matched||!same(d.rows,projectiveRows(r.arguments,r.values)))return
  }else{
    if(r.reused!==undefined)return
    const steps=d.investigation?.steps,summary=[r.population,r.population,r.population,r.population,r.distinctInputs]
    const expectedSql='SELECT '+projectiveExpressions(r.input,r.output,r.coefficients).map((v,i)=>`${v} AS v${i+1}`).join(', ')+' FROM '+d.plan.table
    if(!steps||steps.length!==2||d.plan.sql!==expectedSql||d.sql!==steps[1].sql||!steps[0].sql||!steps[1].sql||
      !same(steps[0].columns,['v1','v2'])||!same(steps[0].rows,r.anchors)||steps[0].total!=='4'||
      !same(steps[1].columns,['v1','v2','v3','v4','v5'])||!same(steps[1].rows,[summary])||steps[1].total!=='1'||
      !same(d.rows,[summary])||!same(d.columns,steps[1].columns)||d.matched!=='1'||d.total!=='1'||
      steps.some(step=>step.approximate||step.limited||step.preview||!same(step.counts,d.counts)||!same(step.sources,d.sources)))return
  }
  return r
}
export function projectiveWarning(d:DataReceipt,locale:Locale,owner?:string){
  if(d.verification?.projective!==undefined&&!verifiedProjective(d,owner))return locale==='he'?
    'הראיות לקשר המתמטי השמור אינן זמינות. בקשו ללמוד אותו שוב מהמקור.':
    'The saved mathematical relationship evidence is unavailable. Ask to learn it again from the source.'
}
export function projectiveTable(r:ProjectiveRelation,locale:Locale){
  const he=locale==='he'
  return {columns:[`${r.input} · ${he?'קלט היפותטי':'hypothetical input'}`,`${r.output} · ${he?'תוצאה מותנית':'conditional result'}`],
    rows:projectiveRows(r.arguments,r.values)}
}
export function projectivePole(locale:Locale){return locale==='he'?'לא מוגדר (מכנה אפס)':'undefined (zero denominator)'}
export function projectiveText(r:ProjectiveRelation,locale:Locale){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const label=(s:string)=>s.replace(/[\[\]<>*_#~|`\\]/gu,' ').slice(0,128)
  const [a,b,c,d]=r.coefficients.map(BigInt),x=label(r.input),y=label(r.output)
  const term=(m:bigint,n:bigint)=>m===0n?String(n):`${m} × ${x}${n<0n?' − '+(-n):' + '+n}`
  const heading=t('Discovered an exact linear-fractional rule within the supplied constant, linear, quadratic and invertible linear-fractional families.',
    'נמצא קשר מדויק מסוג פונקציה ליניארית־שברית מתוך משפחות הפונקציות הקבועות, הליניאריות, הריבועיות והליניאריות־שבריות ההפיכות.')
  const source=r.reused?t(`Reused the relationship verified on all ${r.population} source rows. The source version and access were checked again.`,
    `נעשה שימוש חוזר בקשר שאומת על כל ${r.population} שורות המקור. גרסת המקור וההרשאות נבדקו שוב.`):
    t(`Verified on all ${r.population} rows (${r.distinctInputs} distinct input values).`,`אומת על כל ${r.population} השורות (${r.distinctInputs} ערכי קלט שונים).`)
  const domain=t(`Defined only where ${term(c,d)} ≠ 0. Evaluations are conditional on the learned relationship; the law has only been verified on the source rows.`,
    `מוגדר רק כאשר ${term(c,d)} ≠ 0. החישובים מותנים בקשר שנלמד; הקשר אומת רק בשורות המקור.`)
  const evaluations=projectiveRows(r.arguments,r.values).map(([arg,value])=>`${x} = ${arg} → ${y} = **${value??projectivePole(locale)}**`)
  return [`**${y} = (${term(a,b)}) / (${term(c,d)})**`,heading,source+' '+domain,...evaluations].join('\n\n')
}
