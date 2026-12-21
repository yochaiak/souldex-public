import {affineRequest,affineTurn,evaluateStage,namedFields,relationIdentity,scopedQuestion} from './dataLaw'
import {fractionText} from './dataLawComposition'
import {investigationPlan} from './dataInvestigation'
import {crossSourceColumns,crossSourceLawEvaluation,crossSourceLawRequest,crossSourceRows,crossSourceText,
  dualLawScope,dualVersion,mapCoordinate,sourceLawSegment,sourceLawText,verifiedCrossSourceLaw,verifiedSourceLaw,
  type CrossSourceLawProof,type DualLawScope,type SourceLawOperand,type VerifiedSourceLaw} from './dataSourceLawProof'
import type {Conversation,Locale,Message} from './kinds'
import type {DataCatalog,DataReceipt,DatasetRef} from './dataTypes'

type LawHooks=Parameters<typeof affineTurn>[5]
type Hooks=Pick<LawHooks,'check'|'phase'|'signal'|'record'>&{
  source:(ref:DatasetRef)=>LawHooks&{inspect:()=>Promise<DataCatalog>}}
type Acquisition={kind:'acquire',segment:NonNullable<ReturnType<typeof sourceLawSegment>>,law:NonNullable<ReturnType<typeof affineRequest>>}
type Compose={kind:'compose',request:NonNullable<ReturnType<typeof crossSourceLawRequest>>}
type Evaluation={kind:'evaluate',request:NonNullable<ReturnType<typeof crossSourceLawEvaluation>>}

export function sourceLawRoute(question:string):Acquisition|Compose|Evaluation|undefined{
  const compose=crossSourceLawRequest(question)
  if(compose)return {kind:'compose',request:compose}
  const evaluate=crossSourceLawEvaluation(question)
  if(evaluate)return {kind:'evaluate',request:evaluate}
  const segment=sourceLawSegment(question),law=segment&&affineRequest(segment.base)
  if(segment&&law)return {kind:'acquire',segment,law}
}

function outerReceipt(scope:DualLawScope,operands:DataReceipt[]):DataReceipt{
  return {version:dualVersion(scope),plan:{...investigationPlan('none'),explain:false},
    columns:[],rows:[],matched:'0',total:'0',complete:true,
    cached:operands.every(d=>d.cached),peakBytes:Math.max(...operands.map(d=>d.peakBytes)),
    elapsedMs:operands.reduce((sum,d)=>sum+d.elapsedMs,0),limited:false,approximate:false,sql:'',parameters:[],citations:[],
    warnings:[...new Set(operands.flatMap(d=>d.warnings))],sources:operands.flatMap(d=>d.sources),
    verification:{operations:operands.reduce((sum,d)=>sum+d.verification!.operations,0),
      identities:operands.reduce((sum,d)=>sum+d.verification!.identities,0),sourceTables:operands.length}}
}

const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

function authoredOperand(c:Conversation,refs:DatasetRef[],scope:DualLawScope,index:number){
  const q=c.messages[index],answer=c.messages[index+1]
  if(index<(c.editBoundary??0)||!scopedQuestion(c,q,refs)||answer?.role!=='assistant'||answer.state!=='done'||!answer.data)return
  const authored=sourceLawRoute(q.content),verified=verifiedSourceLaw(answer.data,c.id,scope)
  if(authored?.kind!=='acquire'||!authored.segment.valid||!authored.law.valid||authored.law.arguments.length||
    !verified||verified.proof.turn!==q.id||verified.binding.name!==authored.segment.name||
    !!authored.law.discover!==('kind' in verified.relation||'degree' in verified.relation)||
    !namedFields(authored.law.fields,[verified.relation.input,verified.relation.output]))return
  return {authored,verified,q}
}

function operandPair(c:Conversation,refs:DatasetRef[],scope:DualLawScope,index:number){
  const first=authoredOperand(c,refs,scope,index-4),second=authoredOperand(c,refs,scope,index-2)
  if(!first||!second||first.q.id===second.q.id||first.verified.binding.id===second.verified.binding.id)return
  const fields:CrossSourceLawProof['fields']=[first.verified.relation.input,first.verified.relation.output,
    second.verified.relation.input,second.verified.relation.output]
  return {fields,laws:[first,second] as const}
}

function sourceChain(c:Conversation,refs:DatasetRef[],scope:DualLawScope,route:Compose|Evaluation){
  const index=c.messages.length-1
  if(route.kind==='compose'){
    const pair=operandPair(c,refs,scope,index)
    if(pair&&namedFields(route.request.fields,pair.fields))return {...pair,mapping:route.request.mapping,turn:c.messages[index].id}
    return
  }
  let origin:CrossSourceLawProof|undefined
  for(let i=index-2;i>=(c.editBoundary??0);i-=2){
    const q=c.messages[i],answer=c.messages[i+1]
    if(!scopedQuestion(c,q,refs)||answer?.role!=='assistant'||answer.state!=='done'||!answer.data)return
    const saved=verifiedCrossSourceLaw(answer.data,c.id,scope),authored=sourceLawRoute(q.content)
    if(!saved||!authored||authored.kind==='acquire'||!authored.request.valid||
      !equal(authored.request.arguments,saved.proof.arguments))return
    const proof=saved.proof
    if(origin&&(proof.turn!==origin.turn||!equal(proof.fields,origin.fields)||!equal(proof.mapping,origin.mapping)||
      !equal(proof.operands.map(o=>[o.source,o.turn]),origin.operands.map(o=>[o.source,o.turn]))))return
    origin??=proof
    if(authored.kind==='compose'){
      const pair=operandPair(c,refs,scope,i)
      if(!pair||q.id!==proof.turn||!namedFields(authored.request.fields,pair.fields)||!equal(pair.fields,proof.fields)||
        !equal(authored.request.mapping,proof.mapping)||pair.laws.some((law,j)=>law.q.id!==proof.operands[j].turn||
          law.verified.binding.id!==proof.operands[j].source||
          relationIdentity(law.verified.relation)!==relationIdentity(j===0?saved.first.relation:saved.second.relation)))return
      return {...pair,mapping:authored.request.mapping,turn:q.id}
    }
  }
}

export async function sourceLawTurn(c:Conversation,refs:DatasetRef[],locale:Locale,route:Acquisition|Compose|Evaluation,h:Hooks){
  const t=(en:string,he:string)=>locale==='he'?he:en
  const scope=dualLawScope(refs),selected=c.datasets&&dualLawScope(c.datasets),boundary=c.editBoundary??0
  const current=c.messages.at(-1)
  const unavailable=t('Select the two original, complete local sources. Learn an exact relationship in each by naming its selected source, then state the direction and conversion explicitly.',
    'בחרו את שני מקורות הנתונים המקומיים המלאים. למדו קשר מדויק בכל מקור לפי שמו, ואז ציינו במפורש את הכיוון ואת ההמרה.')
  if(!scope||!selected||!equal(scope,selected)||c.origin||c.cutoff!==undefined&&c.editBoundary===undefined||
    !Number.isSafeInteger(boundary)||boundary<0||boundary>=c.messages.length||!scopedQuestion(c,current,refs)||!current)return {content:unavailable}

  async function acquire(authored:Acquisition,ref:DatasetRef,previous?:VerifiedSourceLaw){
    const hooks=h.source(ref)
    const catalog=await hooks.inspect()
    if(catalog.version!==ref.version)throw Error('data_changed')
    const request={...authored.law,fullTable:true as const}
    return affineTurn(c,request,catalog,[ref],locale,hooks,previous&&{request,relation:previous.relation,turn:previous.proof.turn},false)
  }

  if(route.kind==='acquire'){
    const ref=refs.find(x=>x.name===route.segment.name)
    if(!route.segment.valid||!route.law.valid||route.law.arguments.length||!ref)return {content:t(
      'Name one selected source exactly and request its full-table relationship. For example: Find the exact mathematical relationship between X and Y in source "measurements.csv".',
      'ציינו את השם המדויק של אחד המקורות שנבחרו ובקשו קשר בכל הטבלה. לדוגמה: מצא את הקשר המתמטי המדויק בין X לבין Y במקור "measurements.csv".')}
    await h.check()
    const result=await acquire(route,ref)
    const receipt='data' in result?result.data:undefined
    if(!receipt)return {content:result.content}
    // Do not attach an unqualified single-source receipt to a two-source turn.
    const data=outerReceipt(scope,[receipt])
    data.verification!.sourceLaw={version:1,owner:c.id,scope,source:ref.id,turn:current.id,receipt}
    const verified=verifiedSourceLaw(data,c.id,scope)
    if(!verified)return {content:result.content}
    await h.check()
    h.signal.throwIfAborted()
    h.record(data)
    return {content:sourceLawText(verified,locale),data}
  }

  if(!route.request.valid)return {content:t(
    'Specify all four columns, a nonzero exact multiplier, an exact offset, and up to eight integer or fractional inputs. For example: Compose the verified source relationships from X through Y mapped to U to Z; map with multiplier 2 and offset -1. Evaluate at 1/2.',
    'ציינו ארבע עמודות, מכפיל מדויק שאינו אפס, היסט מדויק ועד שמונה ערכי קלט שלמים או שברים. לדוגמה: הרכב את הקשרים המאומתים משני המקורות מ־X דרך Y מופה אל U עד Z; מכפיל 2 והיסט -1. חשב עבור 1/2.')}
  const chain=sourceChain(c,refs,scope,route)
  if(!chain)return {content:unavailable}

  // A saved coefficient row is a hypothesis only. Repeat each independent
  // full-population acquisition under its original grant before arithmetic.
  await h.check()
  const operands:SourceLawOperand[]=[]
  for(const {authored,verified,q} of chain.laws){
    const ref=refs.find(x=>x.id===verified.binding.id)!
    const result=await acquire(authored,ref,verified)
    const receipt='data' in result?result.data:undefined
    if(!receipt)return {content:unavailable}
    const evidence=outerReceipt(scope,[receipt])
    evidence.verification!.sourceLaw={version:1,owner:c.id,scope,source:ref.id,turn:q.id,receipt}
    if(!verifiedSourceLaw(evidence,c.id,scope))return {content:unavailable}
    operands.push({turn:q.id,source:ref.id,receipt})
  }
  const [first,second]=operands,args=route.request.arguments
  h.phase('Applying the stated coordinate conversion','חישוב המרת ערכי הביניים שהוגדרה')
  const intermediates=await evaluateStage(first,args,c,first.source,h)
  const exceeds=t('A relationship or the stated conversion exceeded the available exact integer precision. The composed result was withheld.',
    'קשר או המרה שהוגדרה חרגו מהדיוק המדויק הזמין. תוצאת ההרכבה לא פורסמה.')
  if(!intermediates)return {content:exceeds}
  const mapped:CrossSourceLawProof['mapped']=[]
  for(const value of intermediates){
    if(value===null){mapped.push(null);continue}
    const coordinate=mapCoordinate(value,chain.mapping)
    if(!coordinate)return {content:exceeds}
    mapped.push(coordinate)
  }
  const out=await evaluateStage(second,mapped.flatMap(value=>value===null?[]:[fractionText(value)!]),c,second.source,h)
  if(!out)return {content:exceeds}
  let next=0
  const values=mapped.map(value=>value===null?null:out[next++])
  const poles=values.map((value,i)=>intermediates[i]===null?'first' as const:value===null?'second' as const:null)
  await h.check()
  h.signal.throwIfAborted()
  const proof:CrossSourceLawProof={version:1,owner:c.id,scope,turn:chain.turn,fields:chain.fields,mapping:chain.mapping,
    operands:[first,second],arguments:args,intermediates,mapped,values,poles}
  const data=outerReceipt(scope,[first.receipt,second.receipt])
  data.columns=crossSourceColumns(chain.fields,locale)
  data.rows=crossSourceRows(proof)
  data.matched=data.total=String(args.length)
  data.verification!.crossSourceLaw=proof
  const verified=verifiedCrossSourceLaw(data,c.id,scope)
  if(!verified)throw Error('data_verification')
  h.record(data)
  return {content:crossSourceText(verified,locale),data}
}
