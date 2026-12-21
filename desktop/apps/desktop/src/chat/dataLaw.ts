import {invoke} from '@tauri-apps/api/core'
import {investigationPlan} from './dataInvestigation'
import {InvestigationHistory} from './dataHistory'
import {quote,resolve,splitWords} from './dataExactScope'
import {projectiveAnchorSql,projectiveExpressions,projectiveText,validProjectiveAnchors,
  validProjectiveCoefficients,validProjectiveEvaluations,verifiedProjective,type ProjectiveRelation} from './dataProjectiveProof'
import {authoredLawArguments,fractionRows,lawWireArgument,polynomialDegree,validPolynomialEvaluations,type ExactFraction} from './dataLawFraction'
import {hasFractionalLaw,legacyLawText,polynomialExpressions,verifiedFractionalLaw,type LawObservations,type LegacyLaw} from './dataFractionalLawProof'
import {composedRows,compositionColumns,compositionText,fractionText,lawCompositionEvaluation,lawCompositionRequest,verifiedLawComposition,
  verifiedLawOperand,type LawCompositionProof,type LawOperand} from './dataLawComposition'
import {crossSourceLawEvaluation,crossSourceLawRequest,hasSourceLaw,sourceLawSegment} from './dataSourceLawProof'
import type {DataCatalog,DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import type {Conversation,Locale,Message} from './kinds'

const exactNumericType=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d+,\d+\))$/iu
const integer=/^(?:0|-?[1-9]\d{0,38})$/u
const whole=/^(?:0|[1-9]\d{0,38})$/u
const lawPrefix=/^(?:(?:please )?(?:find|learn|infer|show|determine|what is) (?:the )?)?exact (?:linear|affine) (?:relationship|relation|rule|formula) (between|from)\s+/iu
const discoveryPrefix=/^(?:(?:please )?(?:find|discover|learn|infer|identify|determine|what is) (?:the )?)?exact (?:mathematical )?(?:relationship|relation|rule|formula) (between|from)\s+/iu
const discoveryHebrew=/^(?:מצא(?:ו)?|גלה(?:ו)?|למד(?:ו)?|הסק(?:ו)?|מהו|מה) (?:את )?(?:ה)?קשר (?:המתמטי )?(?:ה)?מדויק (בין|מ)\s*/u
const hebrewPrefix=/^(?:מצא(?:ו)?|למד(?:ו)?|הסק(?:ו)?|הצג(?:ו)?|מהו|מה) (?:את )?(?:ה)?קשר (?:ה)?(?:ליניארי|אפיני) (?:ה)?מדויק (בין|מ)\s*/u

type Request={fields:string[],arguments:string[],valid:boolean,fullTable?:true,discover?:true}

/** Explicit, complete requests only. Quoted names can contain conjunctions. */
export function affineRequest(question:string):Request|undefined{
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim()
  const explicit=lawPrefix.exec(q)??hebrewPrefix.exec(q)
  const prefix=explicit??discoveryPrefix.exec(q)??discoveryHebrew.exec(q)
  if(!prefix)return
  const body=q.slice(prefix[0].length)
  const parts=splitWords(body,/[.;]\s*(?:evaluate at|evaluate for|חשב(?:ו)? עבור|הערך(?:ו)? עבור)\s+/giu)
  const direction=prefix[1].toLowerCase()
  const full=/(?: across all rows| on the full table| בכל השורות)$/iu
  const fullTable=full.test(parts[0])
  const fields=splitWords(parts[0].replace(full,''),direction==='between'||direction==='בין'?/\s+(?:and|לבין)\s+/giu:/\s+(?:to|אל|ל)\s+/giu)
  const args=authoredLawArguments(parts.length===2?parts[1].split(',').map(s=>s.trim()):[])
  const valid=q.length<=640&&parts.length<=2&&fields.length===2&&fields.every(Boolean)&&args.valid&&
    (parts.length===1||!!args.arguments.length)
  return {fields,arguments:args.arguments,valid,...(fullTable?{fullTable:true}:{}),...(!explicit?{discover:true}:{})}
}

type FitVersion='affine.exact/1'|'polynomial.exact/1'|'projective.exact/1'
type Fit={ok:true,version:'affine.exact/1'|'polynomial.exact/1',status:'learned',coefficients:string[],values:ExactFraction[],degree?:0|1|2}|
  {ok:true,version:'projective.exact/1',status:'learned',coefficients:string[],values:([string,string]|null)[]}|
  {ok:true,version:FitVersion,status:'insufficient'|'underdetermined'|'inconsistent'|'overflow'}
type Proof=NonNullable<DataReceipt['verification']>
type AffineRelation=NonNullable<Proof['affine']>
type PolynomialRelation=NonNullable<Proof['polynomial']>
type Relation=AffineRelation|PolynomialRelation|ProjectiveRelation
type Observation=LawObservations|{projectiveAnchors:string[][]}
const proofFor=(relation:Relation)=>'kind' in relation?{projective:relation}:'degree' in relation?{polynomial:relation}:{affine:relation}
const fitVersion=(observation:Observation):FitVersion=>'projectiveAnchors' in observation?'projective.exact/1':
  'anchors' in observation?'polynomial.exact/1':'affine.exact/1'
const fit=(observation:Observation,args:string[])=>{
  const evaluate=args.map(lawWireArgument)
  return 'projectiveAnchors' in observation?
    invoke<Fit>('projective_state',{observation:{anchors:observation.projectiveAnchors,evaluate}}):
    invoke<Fit>('anchors' in observation?'polynomial_state':'affine_state',{observation:{...observation,evaluate}})
}
type Learned=Extract<Fit,{status:'learned'}>

export function affineEvaluation(question:string){
  const match=/^(?:evaluate (?:the )?learned (?:relationship|relation|rule|formula) at|חשב(?:ו)? (?:את )?(?:ה)?קשר שנלמד עבור)\s+(.+)$/iu.exec(question.trim().replace(/[.!?؟]+$/u,''))
  if(!match)return
  return authoredLawArguments(match[1].split(',').map(x=>x.trim()))
}

// Keep a detached follow-up to a local law on the same local route. The
// identical phrase in an ordinary math conversation remains ordinary chat.
export function detachedLawEvaluation(messages:Message[]){
  const last=messages.at(-1)
  if(last?.role!=='user'||last.datasets?.length)return false
  const sourceComposition=crossSourceLawRequest(last.content)||crossSourceLawEvaluation(last.content)
  if(sourceComposition){
    for(let i=messages.length-3;i>=0;i-=2){
      const question=messages[i],answer=messages[i+1]
      if(question.role!=='user'||answer?.role!=='assistant')return false
      if(question.datasets?.length&&hasSourceLaw(answer.data))return true
      if(!crossSourceLawEvaluation(question.content))return false
    }
    return false
  }
  const source=sourceLawSegment(last.content)
  if(source&&affineRequest(source.base))return true
  const composition=lawCompositionRequest(last.content)||lawCompositionEvaluation(last.content)
  if(!composition&&!affineEvaluation(last.content))return false
  for(let i=messages.length-3;i>=0;i-=2){
    const question=messages[i],reply=messages[i+1]
    if(question.role!=='user'||reply?.role!=='assistant')return false
    const proof=reply.data?.verification
    if(question.datasets?.length&&!!(proof?.affine||proof?.polynomial||proof?.projective||composition&&proof?.lawComposition))return true
    if(!affineEvaluation(question.content)&&!(composition&&(lawCompositionRequest(question.content)||lawCompositionEvaluation(question.content))))return false
  }
  return false
}

// All source reads pass through the ordinary data broker and verifier. The
// independent arithmetic engine receives only exact integer strings or pairs, with
// no table name, column labels, user text or grant.
type Hooks={query:(plan:DataPlan)=>Promise<DataReceipt>,check:()=>Promise<void>,phase:(en:string,he:string)=>void,
  signal:AbortSignal,summary:()=>NonNullable<DataReceipt['verification']>,record:(d:DataReceipt)=>void}

function ensure(ok:unknown):asserts ok{if(!ok)throw Error('data_verification')}
function exactRow(d:DataReceipt,plan:DataPlan,name:string,width:number){
  ensure(d.complete&&!d.limited&&!d.approximate&&!d.fallback&&!d.citations.length&&d.plan.sql===plan.sql&&d.sql&&
    d.rows.length===1&&d.rows[0].length===width&&d.columns.length===width&&
    d.columns.every((c,i)=>c==='v'+(i+1))&&d.total==='1'&&d.matched==='1'&&
    d.counts?.length===1&&d.counts[0].id===plan.table&&whole.test(d.counts[0].rows)&&
    d.sources.length===1&&d.sources[0]===name)
  return {row:d.rows[0],population:d.counts[0].rows}
}

// A current renderer can retain the small numeric state from its own
// complete native check. A restored history is merely a request to check
// the original authored relation again, never evidence on its own.
type Acquired={scope:string,index:number,turn:string,question:string,receipt:string,relation:Relation,observation:Observation,table:string,source:string}
const acquired=new WeakMap<DatasetRef[],Acquired[]>()
type ComposedMemory=Pick<Acquired,'scope'|'index'|'turn'|'question'|'receipt'>
const composedMemory=new WeakMap<DatasetRef[],ComposedMemory>()
function rememberLaw(refs:DatasetRef[],entry:Acquired){
  const previous=acquired.get(refs)?.at(-1)
  acquired.set(refs,previous?.scope===entry.scope&&previous.index===entry.index-2?[previous,entry]:[entry])
}
function canRetain(c:Conversation){return c.policy==='auto'||c.policy==='soul'}
function grantScope(c:Conversation,refs:DatasetRef[]){
  const boundary=c.editBoundary??0,selected=c.datasets?.[0]
  if(c.origin||!c.datasets||c.datasets.length!==1||refs.length!==1||!selected||!refs[0].id||!refs[0].version||
    refs[0].live||refs[0].skipped||refs[0].files!==1||selected.live||selected.skipped||selected.files!==1||
    selected.id!==refs[0].id||selected.version!==refs[0].version||
    c.cutoff!==undefined&&c.editBoundary===undefined||!Number.isSafeInteger(boundary)||boundary<0||boundary>=c.messages.length)return
  return JSON.stringify([c.id,c.policy,c.cutoff,c.editBoundary,c.selected,c.writingId,refs[0].id,refs[0].version])
}
export function scopedQuestion(c:Conversation,q:Message|undefined,refs:DatasetRef[]){
  return !!q?.id&&q.role==='user'&&!q.undo&&q.inputVersion===c.selected&&q.inputWriting===c.writingId&&
    q.datasets?.length===refs.length&&q.datasets.every((r,i)=>r.id===refs[i].id&&r.version===refs[i].version&&
      r.files===refs[i].files&&!r.live&&!r.skipped)
}
function relationReceipt(d:DataReceipt|undefined,version:string,owner:string,source:string){
  if(d?.verification?.projective!==undefined)return d.version===version?verifiedProjective(d,owner,source):undefined
  if(d&&hasFractionalLaw(d))return d.version===version?verifiedFractionalLaw(d,owner,source):undefined
  const relation=d?.verification?.affine??d?.verification?.polynomial
  return d?.version===version&&d.complete&&!d.limited&&!d.approximate&&!d.fallback&&!!relation&&relation.version===1&&
    typeof relation.input==='string'&&typeof relation.output==='string'&&relation.input!==relation.output&&
    typeof relation.population==='string'&&typeof relation.distinctInputs==='string'&&
    whole.test(relation.population)&&whole.test(relation.distinctInputs)&&BigInt(relation.distinctInputs)>=('degree' in relation?4n:3n)&&
    BigInt(relation.distinctInputs)<=BigInt(relation.population)&&Array.isArray(relation.coefficients)&&
    relation.coefficients.length===('degree' in relation?4:3)&&relation.coefficients.every(n=>typeof n==='string'&&integer.test(n))&&
    BigInt(relation.coefficients.at(-1)!)>0n&&(!('degree' in relation)||relation.degree===polynomialDegree(relation.coefficients))?relation:undefined
}
function receiptIdentity(d:DataReceipt){
  return JSON.stringify([d.version,d.plan,d.sql,d.columns,d.rows,d.complete,d.cached,d.limited,d.approximate,
    d.counts,d.sources,d.investigation?.steps,d.verification?.affine,d.verification?.polynomial,d.verification?.projective,d.verification?.lawComposition])
}
export function relationIdentity(relation:Relation){
  if('kind' in relation)return JSON.stringify([relation.kind,relation.owner,relation.source,relation.input,relation.output,relation.population,
    relation.distinctInputs,relation.coefficients,relation.anchors,relation.acquiredTurn])
  return JSON.stringify([relation.input,relation.output,relation.population,relation.distinctInputs,relation.coefficients,'degree' in relation?relation.degree:undefined])
}

function matchingArguments(relation:Relation,args:string[]){
  if('kind' in relation)return JSON.stringify(relation.arguments)===JSON.stringify(args)
  return relation.evaluation?JSON.stringify(relation.evaluation.arguments)===JSON.stringify(args):!args.some(arg=>arg.includes('/'))
}

export function previousAffine(c:Conversation,refs:DatasetRef[]){
  if(!grantScope(c,refs)||!scopedQuestion(c,c.messages.at(-1),refs))return
  const first=c.messages.length-3,minimum=c.editBoundary??0
  let expected:Relation|undefined
  for(let i=first;i>=minimum;i-=2){
    const q=c.messages[i],answer=c.messages[i+1]
    const relation=relationReceipt(answer?.data,refs[0].version,c.id,refs[0].id)
    if(!scopedQuestion(c,q,refs)||answer?.role!=='assistant'||answer.state!=='done'||!relation||
      expected&&relationIdentity(relation)!==relationIdentity(expected))return
    expected??=relation
    const original=affineRequest(q.content)
    if(original?.valid&&!!original.discover===('degree' in relation||'kind' in relation)&&
      (!('kind' in relation||relation.evaluation)||relation.acquiredTurn===q.id)&&matchingArguments(relation,original.arguments))
      return {request:original,relation,turn:q.id}
    const evaluation=affineEvaluation(q.content)
    if(!evaluation?.valid||!matchingArguments(relation,evaluation.arguments))return
  }
}

function verifiedValues(result:Learned,args:string[]){
  if(result.version==='projective.exact/1'){
    ensure(validProjectiveCoefficients(result.coefficients)&&validProjectiveEvaluations(result.coefficients,args,result.values))
    return
  }
  const discovery=result.version==='polynomial.exact/1'
  ensure(Array.isArray(result.coefficients)&&result.coefficients.length===(discovery?4:3)&&
    (!discovery||result.degree===polynomialDegree(result.coefficients))&&validPolynomialEvaluations(result.coefficients,args,result.values))
}

function fractionalEvaluation(relation:LegacyLaw,observation:Observation,args:string[],values:ExactFraction[],owner:string,source:string):LegacyLaw{
  const {evaluation:_,...law}=relation
  if(!args.some(arg=>arg.includes('/')))return law
  ensure(!('projectiveAnchors' in observation))
  return {...law,evaluation:{version:1,owner,source,observations:observation,arguments:args,values}}
}

function relationText(relation:Relation,result:Learned,args:string[],locale:Locale,reused=false){
  if('kind' in relation)return projectiveText(relation,locale)
  ensure(result.version!=='projective.exact/1')
  return legacyLawText(relation,args,result.values,locale,reused)
}

export async function evaluateAcquired(c:Conversation,refs:DatasetRef[],args:string[],locale:Locale,h:Hooks){
  if(!canRetain(c)){
    if(c.datasets){acquired.delete(c.datasets);composedMemory.delete(c.datasets)}
    return
  }
  const scope=grantScope(c,refs),saved=c.datasets&&acquired.get(c.datasets)?.at(-1),q=c.messages.at(-3),reply=c.messages.at(-2)
  if(!scope||!saved||saved.scope!==scope||saved.index!==c.messages.length-3||q?.id!==saved.turn||
    q.content!==saved.question||!scopedQuestion(c,q,refs)||!scopedQuestion(c,c.messages.at(-1),refs)||
    reply?.role!=='assistant'||reply.state!=='done'||
    !reply.data||!relationReceipt(reply.data,refs[0].version,c.id,refs[0].id)||receiptIdentity(reply.data)!==saved.receipt)return
  await h.check()
  h.phase('Evaluating the verified relationship','חישוב לפי הקשר שאומת')
  const result=await fit(saved.observation,args)
  h.signal.throwIfAborted()
  ensure(result?.ok&&result.version===fitVersion(saved.observation))
  if(result.status==='overflow')return {content:locale==='he'?'החישוב חורג מהדיוק המדויק הזמין.':'The requested evaluation exceeds the available exact integer precision.'}
  ensure(result.status==='learned'&&JSON.stringify(result.coefficients)===JSON.stringify(saved.relation.coefficients))
  verifiedValues(result,args)
  let relation:Relation
  if('kind' in saved.relation){
    ensure(result.version==='projective.exact/1')
    relation={...structuredClone(saved.relation),reused:true,arguments:args,values:result.values}
  }else{
    ensure(result.version!=='projective.exact/1')
    relation=fractionalEvaluation({...structuredClone(saved.relation),reused:true},saved.observation,args,result.values,c.id,refs[0].id)
  }
  const headings=locale==='he'?[`${relation.input} · קלט היפותטי`,`${relation.output} · תוצאה מותנית`]:
    [`${relation.input} · hypothetical input`,`${relation.output} · conditional result`]
  const data:DataReceipt={version:refs[0].version,plan:{...investigationPlan('none'),explain:false,table:saved.table},
    columns:headings,rows:fractionRows(args,result.values),
    matched:String(args.length),total:String(args.length),complete:true,cached:true,peakBytes:0,elapsedMs:0,
    limited:false,approximate:false,sql:'',parameters:[],warnings:[],citations:[],
    counts:[{id:saved.table,rows:relation.population}],sources:[saved.source],
    verification:{operations:0,identities:0,sourceTables:1,...proofFor(relation)}}
  await h.check()
  h.signal.throwIfAborted()
  h.record(data)
  if('kind' in relation)ensure(verifiedProjective(data,c.id,refs[0].id))
  else if(relation.evaluation)ensure(verifiedFractionalLaw(data,c.id,refs[0].id))
  const current=c.messages.at(-1)!
  rememberLaw(c.datasets!,{...saved,index:c.messages.length-1,turn:current.id,question:current.content,receipt:receiptIdentity(data)})
  return {content:relationText(relation,result,args,locale,true),data}
}

export async function affineTurn(c:Conversation,request:Request,catalog:DataCatalog,refs:DatasetRef[],locale:Locale,h:Hooks,
  previous?:ReturnType<typeof previousAffine>,retain=true){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const help=request.discover?t('Select one complete table with two different integer columns. For example: Find the exact mathematical relationship between X and Y. Evaluate at 5, -3/5.',
    'בחרו טבלה מלאה אחת ובה שתי עמודות שונות של מספרים שלמים. לדוגמה: מצא את הקשר המתמטי המדויק בין X לבין Y. חשב עבור 5, -3/5.'):t('Select one complete table with two different integer columns. State the input and output columns explicitly, for example: Find the exact linear relationship between X and Y. Evaluate at 5, -3/5.',
    'בחרו טבלה מלאה אחת ובה שתי עמודות שונות של מספרים שלמים. לדוגמה: מצא את הקשר הליניארי המדויק בין X לבין Y. חשב עבור 5, -3/5.')
  const table=catalog.tables[0]
  if(!request.valid||catalog.partial!==false||catalog.skipped||catalog.total!==1||catalog.tables.length!==1||
    table?.kind!=='table'||!/^t\d+(?:_\d+)?$/u.test(table.id)||table.columnCount!==table.columns.length||
    refs.length!==1||refs[0].files!==1||refs[0].live||refs[0].skipped)return {content:help}
  const input=resolve(table.columns,request.fields[0]),output=resolve(table.columns,request.fields[1])
  if(!input||!output||input===output||!exactNumericType.test(input.type)||!exactNumericType.test(output.type))return {content:help}
  if(previous&&(input.name!==previous.relation.input||output.name!==previous.relation.output))return {content:help}
  // SQLite's DECIMAL affinity can contain previously rounded floating
  // values, even when its exported Arrow columns are decimal. The source
  // reader records that limitation; an integer-typed SQLite column must
  // already pass its own exact storage-type check.
  if(table.warnings.some(w=>/source rounding may apply/iu.test(w))&&
    [input,output].some(field=>/^DECIMAL/iu.test(field.type)))return {content:t(
      'The source may have rounded decimal values before import. An exact integer relationship cannot be established from this source.',
      'ייתכן שערכי המקור העשרוניים עוגלו לפני הייבוא. לא ניתן לקבוע קשר מדויק בין מספרים שלמים מהמקור הזה.')}
  const x=`CAST(${quote(input.name)} AS HUGEINT)`,y=`CAST(${quote(output.name)} AS HUGEINT)`
  const paired=`${quote(input.name)} IS NOT NULL AND ${quote(output.name)} IS NOT NULL`
  // CSV numeric columns may be stored as exact decimals with nonzero
  // scale even when every authored value is an integer. Independently
  // compare every original value to its integer cast before admitting
  // any of the cast-derived moments to the engine.
  const integral=`${quote(input.name)} = ${x} AND ${quote(output.name)} = ${y}`
  const plan=(expressions:string[]):DataPlan=>({...investigationPlan('none'),explain:false,table:table.id,tables:[table.id],
    program:'',sql:'SELECT '+expressions.map((v,i)=>`${v} AS v${i+1}`).join(', ')+' FROM '+table.id})
  const learning=plan(['count(*)',`count(*) FILTER (WHERE ${paired})`,`count(*) FILTER (WHERE ${integral})`,
    ...[`count(DISTINCT ${x})`,`sum(${x})`,`sum(${y})`,`sum(${x} * ${x})`,`sum(${x} * ${y})`,`sum(${y} * ${y})`]
      .map(expression=>`${expression} FILTER (WHERE ${paired})`)])
  const history=new InvestigationHistory()
  let data:DataReceipt|undefined
  const finish=async(content:string,relation?:Relation,failed=false)=>{
    await h.check()
    h.signal.throwIfAborted()
    if(data){
      data={...data,complete:!failed&&history.complete,fallback:failed||undefined,
        cached:history.cached,peakBytes:history.peakBytes,elapsedMs:history.elapsedMs,executionBudget:history.executionBudget,
        warnings:[...history.warnings],verification:{...h.summary(),...(relation?proofFor(relation):{})},investigation:{steps:history.steps}}
      h.record(data)
      if(relation&&'kind' in relation)ensure(verifiedProjective(data,c.id,refs[0].id))
      else if(relation?.evaluation)ensure(verifiedFractionalLaw(data,c.id,refs[0].id))
    }
    return {content,data}
  }
  try{
    h.phase('Acquiring the exact relationship','לימוד הקשר המדויק')
    let observation:Observation,population:string,distinct:string
    if(request.discover){
      // Four distinct representatives are enough to select a candidate and
      // supply a held-out witness. They are deliberately not a certificate
      // for the full table; the subsequent query independently checks all rows.
      const anchors:DataPlan={...learning,sql:projectiveAnchorSql(input.name,output.name,table.id)}
      data=await h.query(anchors)
      ensure(data.complete&&!data.limited&&!data.approximate&&!data.fallback&&!data.citations.length&&
        data.plan.sql===anchors.sql&&data.sql&&data.columns.join(',')==='v1,v2'&&data.rows.length<=4&&
        data.total===String(data.rows.length)&&data.matched===data.total&&data.counts?.length===1&&data.counts[0].id===table.id&&
        whole.test(data.counts[0].rows)&&data.sources.length===1&&data.sources[0]===table.name&&
        data.rows.every(r=>r.length===2&&r.every(n=>n!==null&&integer.test(n)))&&
        new Set(data.rows.map(r=>r[0])).size===data.rows.length)
      history.append(t('Four distinct candidate observations','ארבע תצפיות שונות לבחינת הקשר'),data)
      if(data.rows.length!==4)return await finish(t('At least four distinct integer input values are needed to discover and test an exact relationship.',
        'נדרשים לפחות ארבעה ערכי קלט שלמים שונים כדי לגלות ולבדוק קשר מדויק.'))
      population=data.counts[0].rows
      distinct='4'
      observation={anchors:data.rows as string[][]}
    }else{
      data=await h.query(learning)
      const measured=exactRow(data,learning,table.name,9),row=measured.row
      population=measured.population
      history.append(t('Integer observations','תצפיות שלמות'),data)
      const [all,pairs,integers,distinctCount,...sums]=row
      ensure(all===population&&pairs!==null&&integers!==null&&distinctCount!==null&&whole.test(pairs)&&whole.test(integers)&&whole.test(distinctCount)&&
        BigInt(distinctCount)<=BigInt(pairs)&&BigInt(integers)<=BigInt(pairs)&&BigInt(pairs)<=BigInt(population))
      if(pairs!==population)return await finish(t('No full-table relationship was established because some rows have a missing input or output.',
        'לא נקבע קשר המתאים לכל הטבלה משום שבחלק מהשורות חסר ערך קלט או פלט.'))
      if(integers!==population)return await finish(t('No exact integer relationship was established because some source values are not integers.',
        'לא נקבע קשר מדויק בין מספרים שלמים משום שחלק מערכי המקור אינם שלמים.'))
      if(BigInt(distinctCount)<3n)return await finish(t('At least three distinct observed input values are needed to establish and test this relationship.',
        'נדרשים לפחות שלושה ערכי קלט נצפים שונים כדי לקבוע ולבדוק את הקשר.'))
      ensure(sums.every(s=>s!==null&&integer.test(s)))
      distinct=distinctCount
      observation={moments:[pairs,...sums] as string[]}
    }
    let result=await fit(observation,request.arguments)
    h.signal.throwIfAborted()
    ensure(result?.ok&&result.version===fitVersion(observation))
    if('anchors' in observation&&result.status==='inconsistent'){
      observation={projectiveAnchors:observation.anchors}
      result=await fit(observation,request.arguments)
      h.signal.throwIfAborted()
      ensure(result?.ok&&result.version===fitVersion(observation))
    }
    if(result.status==='inconsistent')return await finish(request.discover?t(
      'The observed inputs do not support one exact constant, linear or quadratic equation or an invertible linear-fractional equation.',
      'ערכי הקלט שנבדקו אינם מקיימים משוואה קבועה, ליניארית או ריבועית מדויקת אחת, או פונקציה ליניארית־שברית הפיכה.'):t(
      'The observations do not all satisfy one exact linear relationship.',
      'התצפיות אינן מקיימות כולן קשר ליניארי מדויק אחד.'))
    if(result.status==='insufficient'||result.status==='underdetermined')return await finish(request.discover?t(
      'The observations do not determine and independently support a polynomial of degree at most two or an invertible linear-fractional equation.',
      'אין בתצפיות מספיק מידע כדי לקבוע ולאמת באופן עצמאי פולינום ממעלה שתיים לכל היותר או פונקציה ליניארית־שברית הפיכה.'):t(
      'The observations do not determine a unique exact linear relationship.',
      'לא ניתן לקבוע קשר ליניארי מדויק יחיד מהתצפיות.'))
    if(result.status==='overflow')return await finish(t('The observations or requested evaluations exceed the available exact integer precision.',
      'התצפיות או החישובים המבוקשים חורגים מדיוק המספרים השלמים המדויק הזמין.'),undefined,true)
    ensure(result.status==='learned')
    verifiedValues(result,request.arguments)
    if(result.version==='projective.exact/1')ensure('projectiveAnchors' in observation&&
      validProjectiveCoefficients(result.coefficients)&&validProjectiveAnchors(result.coefficients,observation.projectiveAnchors))
    // Check the engine's extrapolations without trusting its result. The
    // next independent, native query then verifies the learned identity on
    // every row of the unchanged authorised source. No approximate SQL
    // expression or sampled residual can license publication.
    const projective=result.version==='projective.exact/1'
    const expressions=projective?projectiveExpressions(input.name,output.name,result.coefficients as ProjectiveRelation['coefficients']):
      polynomialExpressions(input.name,output.name,result.coefficients,!!request.discover)
    const verification=plan(expressions)
    h.phase('Checking every source row','אימות כל שורות המקור')
    const proof=await h.query(verification)
    const checked=exactRow(proof,verification,table.name,expressions.length)
    ensure(checked.population===population&&checked.row[0]===population&&checked.row[1]!==null&&whole.test(checked.row[1])&&
      BigInt(checked.row[1])<=BigInt(population)&&checked.row[2]!==null&&whole.test(checked.row[2])&&
      BigInt(checked.row[2])<=BigInt(checked.row[1]))
    data=proof
    history.append(t('Full-row equality check','אימות שוויון בכל השורות'),proof)
    if(checked.row[1]!==population)return await finish(t('No complete integer relationship was established because some rows are missing values or contain non-integers.',
      'לא נקבע קשר מלא בין מספרים שלמים משום שחסרים ערכים או שיש ערכים שאינם שלמים.'),undefined,true)
    if(checked.row[2]!==population)return await finish(projective?t('The inferred relationship has a zero denominator on at least one source row. No full-table relationship was established.',
      'לקשר שנלמד יש מכנה אפס לפחות בשורת מקור אחת. לא נקבע קשר המתאים לכל הטבלה.'):
      t('The inferred relationship did not pass the independent full-table check.','הקשר שנלמד לא עבר את האימות העצמאי בכל שורות הטבלה.'),undefined,true)
    if(projective){
      ensure(checked.row[3]!==null&&whole.test(checked.row[3])&&BigInt(checked.row[3])<=BigInt(checked.row[2]))
      if(checked.row[3]!==population)return await finish(t('The inferred relationship did not pass the independent full-table check.',
        'הקשר שנלמד לא עבר את האימות העצמאי בכל שורות הטבלה.'),undefined,true)
    }
    const current=c.messages.at(-1)!
    if(request.discover){
      const count=checked.row[projective?4:3]
      ensure(count!==null&&whole.test(count)&&BigInt(count)>=4n&&BigInt(count)<=BigInt(population))
      distinct=count
    }
    const provenance={version:1 as const,input:input.name,output:output.name,population,distinctInputs:distinct,acquiredTurn:previous?.turn??current.id}
    let relation:Relation=result.version==='projective.exact/1'&&'projectiveAnchors' in observation?
      {...provenance,kind:'mobius',owner:c.id,source:refs[0].id,coefficients:result.coefficients as ProjectiveRelation['coefficients'],
        anchors:observation.projectiveAnchors as ProjectiveRelation['anchors'],arguments:request.arguments,values:result.values}:
      request.discover?{...provenance,degree:result.version==='polynomial.exact/1'?result.degree!:0,coefficients:result.coefficients as [string,string,string,string]}:
      {...provenance,coefficients:result.coefficients as [string,string,string]}
    if(!('kind' in relation)){
      ensure(result.version!=='projective.exact/1')
      relation=fractionalEvaluation(relation,observation,request.arguments,result.values,c.id,refs[0].id)
    }
    if(previous&&relationIdentity(relation)!==relationIdentity(previous.relation))return await finish(t(
      'The earlier relationship could not be authenticated against the current source. Ask to learn the full-table relationship again.',
      'לא ניתן היה לאמת את הקשר הקודם מול המקור הנוכחי. בקשו ללמוד שוב את הקשר בכל הטבלה.'),undefined,true)
    const answer=await finish(relationText(relation,result,request.arguments,locale),relation)
    const scope=grantScope(c,refs)
    if(retain){
      if(canRetain(c)&&scope&&answer.data&&scopedQuestion(c,current,refs))rememberLaw(c.datasets!,{scope,index:c.messages.length-1,
        turn:current.id,question:current.content,receipt:receiptIdentity(answer.data),
        relation:structuredClone(relation),observation,table:table.id,source:table.name})
      else if(c.datasets){acquired.delete(c.datasets);composedMemory.delete(c.datasets)}
    }
    return answer
  }catch(e){
    h.signal.throwIfAborted()
    const message=e instanceof Error?e.message:String(e)
    if(!/^data_(?:numeric|types|sql|sql_function|sql_complex|record_limit|limit)$/u.test(message))throw e
    return await finish(t('The complete population could not be checked at the available exact integer precision. No relationship was established.',
      'לא ניתן היה לבדוק את כל האוכלוסייה בדיוק המספרים השלמים הזמין. לא נקבע קשר.'),undefined,true)
  }
}

type OriginalLaw={index:number,question:Message,receipt:DataReceipt,request:Request,relation:Relation}
type CompositionRequest=NonNullable<ReturnType<typeof lawCompositionRequest>|ReturnType<typeof lawCompositionEvaluation>>
type CompositionHistory={fields:[string,string,string],laws:[OriginalLaw,OriginalLaw],turn:string,
  previous?:NonNullable<ReturnType<typeof verifiedLawComposition>>,previousReceipt?:DataReceipt}
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

export function namedFields(raw:string[],names:string[]){
  const columns=names.map(name=>({name,type:'HUGEINT'}))
  return raw.length===names.length&&names.every((name,i)=>resolve(columns,raw[i])?.name===name)
}

function originalLaw(c:Conversation,refs:DatasetRef[],index:number):OriginalLaw|undefined{
  if(index<(c.editBoundary??0))return
  const question=c.messages[index],answer=c.messages[index+1],receipt=answer?.data
  if(!scopedQuestion(c,question,refs)||answer?.role!=='assistant'||answer.state!=='done'||!receipt||receipt.version!==refs[0].version)return
  const request=affineRequest(question.content),verified=verifiedLawOperand(receipt,c.id,refs[0].id)
  if(!request?.valid||!verified)return
  const relation=verified.relation
  if(!!request.discover!==('degree' in relation||'kind' in relation)||relation.acquiredTurn!==undefined&&relation.acquiredTurn!==question.id||
    !matchingArguments(relation,request.arguments)||!namedFields(request.fields,[relation.input,relation.output]))return
  return {index,question,receipt,request,relation}
}

function originalPair(c:Conversation,refs:DatasetRef[],index:number){
  const first=originalLaw(c,refs,index-4),second=originalLaw(c,refs,index-2)
  if(!first||!second||first.question.id===second.question.id||first.relation.output!==second.relation.input||
    first.receipt.plan.table!==second.receipt.plan.table||!equal(first.receipt.counts,second.receipt.counts)||!equal(first.receipt.sources,second.receipt.sources))return
  const fields:[string,string,string]=[first.relation.input,first.relation.output,second.relation.output]
  if(new Set(fields).size!==3)return
  return {fields,laws:[first,second] as [OriginalLaw,OriginalLaw]}
}

function compositionIdentity(value:NonNullable<ReturnType<typeof verifiedLawComposition>>){
  return JSON.stringify([value.proof.turn,value.proof.fields,value.proof.operands.map(operand=>operand.turn),
    relationIdentity(value.first),relationIdentity(value.second)])
}

function compositionHistory(c:Conversation,refs:DatasetRef[],request:CompositionRequest):CompositionHistory|undefined{
  const index=c.messages.length-1,current=c.messages[index]
  if(!grantScope(c,refs)||!scopedQuestion(c,current,refs))return
  if('fields' in request){
    const pair=originalPair(c,refs,index)
    if(pair&&namedFields(request.fields,pair.fields))return {...pair,turn:current.id}
    return
  }
  // Only a contiguous chain of explicitly composed evaluations may reach
  // the original pair. An ordinary calculation or edited turn ends it.
  let previous:NonNullable<ReturnType<typeof verifiedLawComposition>>|undefined,previousReceipt:DataReceipt|undefined
  for(let i=index-2;i>=(c.editBoundary??0);i-=2){
    const q=c.messages[i],answer=c.messages[i+1],receipt=answer?.data
    if(!scopedQuestion(c,q,refs)||answer?.role!=='assistant'||answer.state!=='done'||!receipt||receipt.version!==refs[0].version)return
    const saved=verifiedLawComposition(receipt,c.id,refs[0].id)
    if(!saved||previous&&compositionIdentity(saved)!==compositionIdentity(previous))return
    previous??=saved;previousReceipt??=receipt
    const origin=lawCompositionRequest(q.content)
    if(origin?.valid&&q.id===saved.proof.turn&&namedFields(origin.fields,saved.proof.fields)&&equal(origin.arguments,saved.proof.arguments)){
      const pair=originalPair(c,refs,i)
      if(!pair||!equal(pair.fields,saved.proof.fields)||pair.laws.some((law,j)=>law.question.id!==saved.proof.operands[j].turn||
        relationIdentity(law.relation)!==relationIdentity(j===0?saved.first:saved.second)))return
      return {...pair,turn:q.id,previous,previousReceipt}
    }
    const evaluated=lawCompositionEvaluation(q.content)
    if(!evaluated?.valid||!equal(evaluated.arguments,saved.proof.arguments))return
  }
}

export async function evaluateStage(operand:LawOperand,args:string[],c:Conversation,source:string,h:Pick<Hooks,'signal'>){
  const acquired=verifiedLawOperand(operand.receipt,c.id,source)
  ensure(acquired)
  if(!args.length)return []
  const result=await fit(acquired.observation,args)
  h.signal.throwIfAborted()
  ensure(result?.ok&&result.version===fitVersion(acquired.observation))
  if(result.status==='overflow')return
  ensure(result.status==='learned'&&equal(result.coefficients,acquired.relation.coefficients))
  verifiedValues(result,args)
  return result.values
}

export async function composeLawTurn(c:Conversation,refs:DatasetRef[],locale:Locale,request:CompositionRequest,
  h:Hooks&{inspect:()=>Promise<DataCatalog>}){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const unavailable=t('Learn the two exact relationships in the preceding two turns on the same complete selected table, then state the input, intermediate and output columns explicitly.',
    'למדו את שני הקשרים המדויקים בשתי ההודעות הקודמות בטבלה המלאה שנבחרה, ואז ציינו במפורש את עמודת הקלט, עמודת הביניים ועמודת הפלט.')
  if(!request.valid)return {content:t('Specify the exact direction and up to eight integer or fractional inputs, for example: Compose the verified relationships from X through Y to Z. Evaluate at 1/2.',
    'ציינו את הכיוון המדויק ועד שמונה ערכי קלט שלמים או שברים, לדוגמה: הרכב את הקשרים המאומתים מ־X דרך Y אל Z. חשב עבור 1/2.')}
  const history=compositionHistory(c,refs,request),scope=grantScope(c,refs)
  if(!history||!scope||!c.datasets)return {content:unavailable}
  if(!canRetain(c)){acquired.delete(c.datasets);composedMemory.delete(c.datasets)}
  await h.check()
  h.signal.throwIfAborted()
  const current=c.messages.at(-1)!,source=refs[0].id,states=acquired.get(c.datasets),memory=composedMemory.get(c.datasets)
  let operands:LawOperand[]=[]
  if(canRetain(c)&&history.previous&&history.previousReceipt&&memory?.scope===scope&&memory.index===c.messages.length-3&&
    memory.turn===c.messages.at(-3)?.id&&memory.question===c.messages.at(-3)?.content&&memory.receipt===receiptIdentity(history.previousReceipt))
    operands=history.previous.proof.operands
  else if(canRetain(c)&&!history.previous&&states?.length===2&&history.laws.every((law,i)=>states[i].scope===scope&&states[i].index===law.index&&
    states[i].turn===law.question.id&&states[i].question===law.question.content&&states[i].receipt===receiptIdentity(law.receipt)&&
    relationIdentity(states[i].relation)===relationIdentity(law.relation)&&law.relation.acquiredTurn===law.question.id))
    operands=history.laws.map(law=>({turn:law.question.id,receipt:law.receipt}))
  const reused=operands.length===2
  if(!reused){
    const catalog=await h.inspect()
    if(catalog.version!==refs[0].version)return {content:unavailable}
    for(const law of history.laws){
      const before=h.summary()
      const local={...h,summary:()=>{const after=h.summary();return {...after,operations:after.operations-before.operations,identities:after.identities-before.identities}}}
      const checked=await affineTurn(c,{...law.request,arguments:[],fullTable:true},catalog,refs,locale,local,
        {request:law.request,relation:law.relation,turn:law.question.id},false)
      const receipt='data' in checked?checked.data:undefined
      const verified=receipt&&verifiedLawOperand(receipt,c.id,source)
      if(!verified||relationIdentity(verified.relation)!==relationIdentity(law.relation))return {content:unavailable}
      operands.push({turn:law.question.id,receipt:receipt!})
    }
  }
  h.phase('Evaluating both verified relationships','חישוב לפי שני הקשרים שאומתו')
  const intermediates=await evaluateStage(operands[0],request.arguments,c,source,h)
  if(!intermediates)return {content:t('The first relationship exceeds the available exact integer precision. The composed result was withheld.',
    'הקשר הראשון חורג מהדיוק המדויק הזמין. תוצאת ההרכבה לא פורסמה.')}
  const secondArgs=intermediates.flatMap(value=>value===null?[]:[fractionText(value)!])
  const second=await evaluateStage(operands[1],secondArgs,c,source,h)
  if(!second)return {content:t('The second relationship exceeds the available exact integer precision. The composed result was withheld.',
    'הקשר השני חורג מהדיוק המדויק הזמין. תוצאת ההרכבה לא פורסמה.')}
  let at=0
  const values=intermediates.map(value=>value===null?null:second[at++])
  const poles=values.map((value,i)=>intermediates[i]===null?'first' as const:value===null?'second' as const:null)
  await h.check()
  h.signal.throwIfAborted()
  const proof:LawCompositionProof={version:1,owner:c.id,source,turn:history.turn,fields:history.fields,
    operands:operands as [LawOperand,LawOperand],arguments:request.arguments,intermediates,values,poles,...(reused?{reused:true}:{})}
  const first=operands[0].receipt,other=operands[1].receipt
  const data:DataReceipt={version:refs[0].version,plan:{...investigationPlan('none'),table:first.plan.table,explain:false},
    columns:compositionColumns(history.fields,locale),rows:composedRows(proof),matched:String(request.arguments.length),total:String(request.arguments.length),
    complete:true,cached:reused||first.cached&&other.cached,peakBytes:reused?0:Math.max(first.peakBytes,other.peakBytes),
    elapsedMs:reused?0:first.elapsedMs+other.elapsedMs,limited:false,approximate:false,sql:'',parameters:[],citations:[],
    warnings:[...new Set([...first.warnings,...other.warnings])],counts:first.counts,sources:first.sources,
    verification:{...h.summary(),sourceTables:1,lawComposition:proof}}
  h.record(data)
  const verified=verifiedLawComposition(data,c.id,source)
  ensure(verified)
  if(canRetain(c))composedMemory.set(c.datasets,{scope,index:c.messages.length-1,turn:current.id,question:current.content,receipt:receiptIdentity(data)})
  return {content:compositionText(verified,locale),data}
}
