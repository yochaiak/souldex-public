import {invoke} from '@tauri-apps/api/core'
import {investigationPlan} from './dataInvestigation'
import {dataBytes,InvestigationHistory} from './dataHistory'
import {quote,resolve,normalize,splitWords,integer as exactNumericType} from './dataExactScope'
import type {DataCatalog,DataColumn,DataPlan,DataReceipt,DataTable,DatasetRef} from './dataTypes'
import type {Conversation,Locale,Message} from './kinds'

const whole=/^(?:0|[1-9]\d{0,19})$/u
const signed=/^(?:0|-?[1-9]\d{0,38})$/u
const textType=/^(?:VARCHAR|TEXT|STRING)$/iu
const maxColumns=8
const maxCompositeChecks=64
const keyBound=1000000000000n
const populationBound=100000000n
const affineInteger=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT)|HUGEINT|DECIMAL\(\d+,\d+\))$/iu
const tableId=/^t\d+(?:_\d+)?$/u
const sourceColumns=(table:DataTable)=>table.columns.filter(c=>c.name!=='__row').length
const discovery=/^(?:please )?(?:discover|find|identify|learn) (?:how (?:the )?(?:two|selected) tables relate|(?:the )?(?:relationship|shared key) between (?:the )?(?:two|selected) tables)( across all rows)?[.!?]?$/iu
const transformedDiscovery=/^(?:please )?(?:discover|find|identify|learn) an exact transformed key between (?:the )?(?:two selected|two|selected) tables$/iu
const transformedDiscoveryHe=/^(?:גלה|מצא|זהה|למד)(?:ו)? מפתח מותמר מדויק בין שתי הטבלאות$/u
const discoveryHe=/^(?:גלה|מצא|זהה|למד)(?:ו)? (?:כיצד שתי הטבלאות קשורות|את הקשר בין שתי הטבלאות)( בכל השורות)?[.!?]?$/u
const foreignDiscovery=/^(?:please )?(?:discover|find|identify) (?:the )?(?:foreign[ -]keys?|foreign[ -]key relationships?) between (?:the )?(?:two selected|two|selected) tables across all rows$/iu
const foreignDiscoveryHe=/^(?:גלה|מצא|זהה)(?:ו)? (?:את )?מפתחות זרים בין שתי הטבלאות בכל השורות$/u
const reconcilePrefix=/^(?:please )?reconcile\s+/iu
const reconcileHe=/^(?:התאם|השווה)(?:ו)?\s+/u
const roleClarificationEn='No unique previously verified financial field recipe matches these tables. Specify both amount fields, currency and both currency fields.'
const roleClarificationHe='לא נמצא מתכון יחיד של עמודות כספיות שאומת בעבר ומתאים לטבלאות אלו. ציינו את שתי עמודות הסכום, המטבע ושתי עמודות המטבע.'

type Reconciliation={kind:'reconcile',amounts:string[],currencies:string[],currency:string,valid:boolean,learned?:true,
  learnEquivalences?:true,useEquivalences?:true}
type ForeignRoles={table:string,key:string,amount:string,currencyField:string}
type ForeignReconciliation={kind:'foreign_reconcile',roles?:[ForeignRoles,ForeignRoles],currency:string}
type Request={kind:'discover',fullTable:boolean,transformed?:true}|{kind:'foreign_key',fullTable:true}|Reconciliation|ForeignReconciliation
export function foreignReconciliationExportRequest(question:string):'docx'|'xlsx'|undefined{
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim()
  const en=/^(?:please )?(?:export|save|convert) (?:the |this )?(?:verified )?(?:grouped(?: foreign[ -]key)?|foreign[ -]key) reconciliation (?:as|to|into) (?:an? )?(?:editable )?(excel|xlsx|word|docx)(?: file| workbook| document)?$/iu.exec(q)
  const he=/^(?:ייצא|תייצא|שמור|תשמור|המר|תמיר)(?:ו)? (?:את )?(?:ה)?התאמה(?: הכספית)? (?:המקובצת|לפי מפתח זר)(?: המאומתת)? (?:ל|כ|ב)[־-]? *(?:קובץ |מסמך )?(אקסל|excel|xlsx|וורד|word|docx)$/iu.exec(q)
  const format=(en??he)?.[1].toLowerCase()
  return format===undefined?undefined:/^(?:excel|xlsx|אקסל)$/u.test(format)?'xlsx':'docx'
}
const quotedRole='("(?:[^\"]|\"\")+"|“[^”]+”)'
const foreignReconcileEn=new RegExp(`^(?:please )?reconcile child ${quotedRole} key ${quotedRole} amount ${quotedRole} currency field ${quotedRole} with parent ${quotedRole} key ${quotedRole} expected amount ${quotedRole} currency field ${quotedRole} using the discovered foreign key in ([A-Z]{3}) minor units across all rows$`,'iu')
const foreignReconcileHe=new RegExp(`^התאם(?:ו)? ילד ${quotedRole} מפתח ${quotedRole} סכום ${quotedRole} עמודת מטבע ${quotedRole} מול אב ${quotedRole} מפתח ${quotedRole} סכום צפוי ${quotedRole} עמודת מטבע ${quotedRole} לפי המפתח הזר שנמצא ב ([A-Z]{3}) ביחידות משנה בכל השורות$`,'iu')
function foreignRoles(values:string[]):ForeignRoles{
  const [table,key,amount,currencyField]=values
  return {table:table.slice(1,-1).replaceAll('""','"'),key,amount,currencyField}
}
export function relationRequest(question:string):Request|undefined{
  const q=question.trim().replace(/[.!?؟]+$/u,'').trim()
  if(transformedDiscovery.test(q)||transformedDiscoveryHe.test(q))return {kind:'discover',fullTable:true,transformed:true}
  if(foreignDiscovery.test(q)||foreignDiscoveryHe.test(q))return {kind:'foreign_key',fullTable:true}
  const find=discovery.exec(q)??discoveryHe.exec(q)
  if(find)return {kind:'discover',fullTable:!!find[1]}
  if(/^(?:please )?reconcile child\s+|^התאם(?:ו)? ילד\s+/iu.test(q)){
    const match=q.length<=1800?(foreignReconcileEn.exec(q)??foreignReconcileHe.exec(q)):null
    return {kind:'foreign_reconcile',currency:match?.[9].toUpperCase()??'',
      ...(match?{roles:[foreignRoles(match.slice(1,5)),foreignRoles(match.slice(5,9))]}:{})}
  }
  if(/^(?:please )?reconcile using the learned fields and the discovered key$/iu.test(q)||
    /^התאם לפי העמודות שנלמדו ולפי המפתח שנלמד$/u.test(q))
    return {kind:'reconcile',learned:true,amounts:[],currencies:[],currency:'',valid:true}
  if(/^(?:please )?reconcile using the learned equivalent fields and the discovered key$/iu.test(q)||
    /^התאם לפי העמודות השקולות שנלמדו ולפי המפתח שנלמד$/u.test(q))
    return {kind:'reconcile',learned:true,useEquivalences:true,amounts:[],currencies:[],currency:'',valid:true}
  const prefix=reconcilePrefix.exec(q)??reconcileHe.exec(q)
  if(!prefix||!/using the discovered key|לפי המפתח שנלמד/iu.test(q))return
  const teaching=splitWords(q,/;\s*(?:learn equivalent field names|למד שמות עמודות שקולים)$/giu)
  const parts=splitWords(teaching[0].slice(prefix[0].length),/\s+(?:using the discovered key in|לפי המפתח שנלמד ב)\s*/giu)
  const fields=splitWords(parts[0],/\s+(?:with|against|מול)\s+/giu)
  const money=splitWords(parts[1]??'',/;\s*(?:currency fields|עמודות מטבע)\s+/giu)
  const currency=/^([A-Z]{3})\s+(?:minor units|ביחידות משנה)$/iu.exec(money[0]??'')?.[1].toUpperCase()??''
  const currencies=splitWords(money[1]??'',/\s+(?:and|ו|לבין)\s+/giu)
  return {kind:'reconcile',amounts:fields,currencies,currency,valid:q.length<=720&&parts.length===2&&money.length===2&&
    fields.length===2&&fields.every(Boolean)&&currencies.length===2&&currencies.every(Boolean)&&!!currency,
    ...(teaching.length===2?{learnEquivalences:true}:{})}
}

export type RelationSide={table:string,name:string,key:string,type:string,eligible:number,columns:number,second?:{key:string,type:string}}
export const relationKeys=(s:RelationSide)=>s.second?[s.key,s.second.key]:[s.key]
export const relationKeyLabel=(s:RelationSide)=>relationKeys(s).join(' + ')
type FieldEquivalences={amounts:[string[],string[]],currencies:[string[],string[]]}
type FieldComparison={role:number,field:DataColumn,candidate:DataColumn}
type EqualityWitness={side:number,field:string,candidate:string,fromTurn:string}
type ReusedEquality={side:number,field:string,candidate:string,witnesses:EqualityWitness[]}
export type RelationProof={version:1|2|3,left:RelationSide,right:RelationSide,population:string,candidates:number,acquiredTurn:string,
  transform?:[string,string,string],squaredPruned?:number,reused?:true,reconciliation?:{currency:string,leftAmount:string,rightAmount:string,leftCurrency:string,rightCurrency:string,
    reusedTotals?:{side:number,total:string,fromTurn:string,fromFields?:{amount:string,currencyField:string}}[],reusedFieldEqualities?:ReusedEquality[],learnedFieldsFrom?:string,fieldEquivalences?:FieldEquivalences,usedEquivalentFields?:true,revalidatedFieldEquivalences?:FieldEquivalences}}
type ForeignKeyField={key:string,type:string,present:string,distinct:string}
type ForeignKeyTable={table:string,name:string,rows:string,columns:number,fields:ForeignKeyField[]}
type ForeignKeyPair=[childSide:0|1,childColumn:number,parentColumn:number]
type ForeignKeyCheck=[...ForeignKeyPair,matched:string]
export type ForeignKeyProof={tables:[ForeignKeyTable,ForeignKeyTable],checked:ForeignKeyCheck[]}&({version:1}|{version:2,pooled:number}|{version:3,sourceBytes:number})
type ForeignReconciliationSide={table:string,name:string,key:string,type:string,rows:string,distinct:string,amount:string,amountType:string,currencyField:string,currencyType:string}
export type ForeignReconciliationProof={version:1|2,acquiredTurn:string,currency:string,child:ForeignReconciliationSide,parent:ForeignReconciliationSide}
type CountProfile=[string,string,number]
type Pair=[number,number]
type Mapping=[number,number,number,number]
type TupleId=[number,number,number]
type CompositeEvidence=Omit<Evidence,'proof'>&{tuples:[...TupleId,string][],proof:[...Mapping,string][]}
type Evidence={leftRows:string,rightRows:string,left:CountProfile[],right:CountProfile[],proof:[number,number,string][]}
type Resolution={ok:true,version:'relation.exact/1',status:'pending'|'unique'|'none'|'ambiguous',selected:Pair|null,
  candidates:Pair[],pending:Pair[],matching:Pair[]}
type CompositeResolution={ok:true,version:'relation.exact/2',status:Resolution['status'],selected:Mapping|null,
  requiredTuples:TupleId[],pendingTuples:TupleId[],candidates:Mapping[],pending:Mapping[],matching:Mapping[]}
type Hooks={query:(plan:DataPlan)=>Promise<DataReceipt>,inspect:()=>Promise<DataCatalog>,check:()=>Promise<void>,
  summary:()=>NonNullable<DataReceipt['verification']>,record:(d:DataReceipt)=>void,phase:(en:string,he:string)=>void,signal:AbortSignal}
const count=(n:unknown):n is string=>typeof n==='string'&&whole.test(n)&&BigInt(n)<=18446744073709551615n
function ensure(ok:unknown):asserts ok{if(!ok)throw Error('data_verification')}
function name(s:string){return s.replace(/[\[\]<>*_#~|`\\]/gu,' ').slice(0,160)}
function same(a:unknown,b:unknown){return JSON.stringify(a)===JSON.stringify(b)}
function makePlan(tables:DataTable[],sql:string):DataPlan{
  return {...investigationPlan('none'),explain:false,table:tables[0].id,tables:tables.map(t=>t.id),program:'',sql}
}
function exact(d:DataReceipt,plan:DataPlan,tables:DataTable[],width:number,rows:number){
  ensure(d.complete&&!d.limited&&!d.approximate&&!d.fallback&&!d.citations.length&&d.plan.sql===plan.sql&&d.sql&&
    d.columns.length===width&&d.rows.length===rows&&d.rows.every(row=>row.length===width)&&
    d.total===String(rows)&&d.matched===d.total&&d.counts?.length===tables.length&&
    tables.every(t=>d.counts!.some(c=>c.id===t.id&&count(c.rows)))&&d.sources.length===new Set(tables.map(t=>t.name)).size&&
    tables.every(t=>d.sources.includes(t.name)))
  return tables.map(t=>d.counts!.find(c=>c.id===t.id)!.rows)
}
function completeCatalog(catalog:DataCatalog,refs:DatasetRef[]){
  return catalog.partial===false&&!catalog.skipped&&catalog.total===2&&catalog.tables.length===2&&
    catalog.tables.every(t=>t.kind==='table'&&tableId.test(t.id)&&t.columnCount===t.columns.length)&&
    catalog.tables[0].id!==catalog.tables[1].id&&refs.every(r=>!r.live&&!r.skipped)&&refs.reduce((n,r)=>n+r.files,0)<=2
}
function eligible(table:DataTable){
  // No generated row number, floating type, implicit coercion, or column
  // whose exact values are known to have rounded on import.
  return table.columns.filter(c=>c.name!=='__row'&&resolve(table.columns,quote(c.name))===c&&
    (textType.test(c.type)||exactNumericType.test(c.type)&&!(/^DECIMAL/iu.test(c.type)&&table.warnings.some(w=>/source rounding may apply/iu.test(w)))))
}
function acceptedScope(c:Conversation,refs:DatasetRef[]){
  const boundary=c.editBoundary??0
  if(c.origin||!c.datasets||!refs.length||refs.length!==c.datasets.length||refs.some((r,i)=>r.live||r.skipped||!r.id||!r.version||
    c.datasets![i].live||c.datasets![i].skipped||r.id!==c.datasets![i].id||r.version!==c.datasets![i].version||r.files!==c.datasets![i].files)||
    c.cutoff!==undefined&&c.editBoundary===undefined||!Number.isSafeInteger(boundary)||boundary<0||boundary>=c.messages.length)return
  return JSON.stringify([c.id,c.policy,c.cutoff,c.editBoundary,c.selected,c.writingId,refs.map(r=>[r.id,r.version,r.files])])
}
function scopedQuestion(c:Conversation,q:Message|undefined,refs:DatasetRef[]){
  return !!q?.id&&q.role==='user'&&!q.undo&&q.inputVersion===c.selected&&q.inputWriting===c.writingId&&
    q.datasets?.length===refs.length&&q.datasets.every((r,i)=>r.id===refs[i].id&&r.version===refs[i].version&&r.files===refs[i].files&&!r.live&&!r.skipped)
}
function relationIdentity(r:RelationProof){return JSON.stringify([r.version,r.left,r.right,r.population,r.candidates,r.acquiredTurn,r.transform,r.squaredPruned])}
function receiptIdentity(d:DataReceipt){return JSON.stringify([d.version,d.plan,d.sql,d.columns,d.rows,d.complete,d.cached,d.limited,d.approximate,
  d.fallback,d.counts,d.sources,d.investigation?.steps,d.verification?.relation])}
function validRelation(d:DataReceipt|undefined,version:string){
  const r=d?.verification?.relation
  const valid=(s:RelationSide)=>typeof s?.name==='string'&&typeof s.key==='string'&&tableId.test(s.table)&&typeof s.type==='string'&&
    Number.isInteger(s.eligible)&&s.eligible>=1&&s.eligible<=maxColumns&&Number.isInteger(s.columns)&&s.columns>=s.eligible
  const second=(s:RelationSide)=>typeof s.second?.key==='string'&&s.key!==s.second.key&&typeof s.second.type==='string'&&s.eligible>=2
  const transform=r?.transform
  const affine=r?.version===3&&r.left&&r.right&&!r.left.second&&!r.right.second&&Array.isArray(transform)&&transform.length===3&&
    transform.every(v=>typeof v==='string'&&signed.test(v))&&BigInt(transform[0])!==0n&&BigInt(transform[2])>0n&&
    [BigInt(transform[0]),BigInt(transform[2])].every(v=>v>=-2n*keyBound&&v<=2n*keyBound)&&
    BigInt(transform[1])>=-4n*keyBound**2n&&BigInt(transform[1])<=4n*keyBound**2n&&affineInteger.test(r.left.type)&&affineInteger.test(r.right.type)
  return d?.version===version&&d.complete&&!d.limited&&!d.approximate&&!d.fallback&&r&&valid(r.left)&&valid(r.right)&&
    (affine||!transform&&(r.version===1&&!r.left.second&&!r.right.second||r.version===2&&second(r.left)&&second(r.right)&&r.left.second!.type===r.right.second!.type))&&
    r.left.table!==r.right.table&&(affine||r.left.type===r.right.type)&&count(r.population)&&BigInt(r.population)>=(affine?3n:2n)&&(!affine||BigInt(r.population)<=populationBound)&&
    Number.isInteger(r.candidates)&&r.candidates>=1&&r.candidates<=(r.version===1?maxColumns**2:maxCompositeChecks)&&
    (r.squaredPruned===undefined||affine&&Number.isInteger(r.squaredPruned)&&r.squaredPruned>=0&&r.candidates+r.squaredPruned<=2*maxColumns**2)&&
    typeof r.acquiredTurn==='string'?r:undefined
}
type SourceTotal={side:number,amount:string,currencyField:string,currency:string,total:string,fromTurn:string}
type Acquired={scope:string,index:number,turn:string,question:string,receipt:string,relation:RelationProof,tables:DataTable[],totals:SourceTotal[],equalities:EqualityWitness[]}
const maxRetainedTotals=8
const maxRetainedEqualities=maxColumns*(maxColumns-1)
// Each edge is an independently measured full-row same-type equality in
// this exact live scope. Paths compose only within the same source table.
function equalityPath(facts:EqualityWitness[],side:number,field:string,candidate:string){
  const queue:{name:string,path:EqualityWitness[]}[]=[{name:field,path:[]}]
  const seen=new Set([field])
  for(const node of queue){
    if(node.name===candidate)return node.path
    for(const edge of facts){
      if(edge.side!==side)continue
      const next=edge.field===node.name?edge.candidate:edge.candidate===node.name?edge.field:undefined
      if(next===undefined||seen.has(next))continue
      seen.add(next);queue.push({name:next,path:[...node.path,edge]})
    }
  }
}
function equalityKey(v:Pick<EqualityWitness,'side'|'field'|'candidate'>){return JSON.stringify([v.side,[v.field,v.candidate].sort()])}
const totalKey=(s:Pick<SourceTotal,'side'|'amount'|'currencyField'|'currency'>)=>JSON.stringify([s.side,s.amount,s.currencyField,s.currency])
const acquired=new WeakMap<DatasetRef[],Acquired>()
const retaining=(c:Conversation)=>c.policy==='auto'||c.policy==='soul'
type FieldRecipe={owner:string,context:string,question:string,scope:string,amounts:[string,string],currencies:[string,string],currency:string,
  equivalences?:FieldEquivalences}
// A recipe contains previously authored role labels and any explicitly
// requested, independently measured equivalent field names. It never
// contains numeric source values, key transformations, grants as authority or
// a learned total. Its live provenance is bound to the exact authored Message.
const fieldRecipes=new WeakMap<Message,FieldRecipe>()
const recipeContext=(c:Conversation)=>JSON.stringify([c.id,c.policy,c.cutoff,c.editBoundary,c.selected,c.writingId])
const recipeScope=(q:Message)=>JSON.stringify(q.datasets?.map(r=>[r.id,r.version,r.files]))
function teachFields(c:Conversation,refs:DatasetRef[],request:Reconciliation,proof:RelationProof){
  const q=c.messages.at(-1),roles=proof.reconciliation
  if(request.learned||!roles||!q||!retaining(c)||!acceptedScope(c,refs)||!scopedQuestion(c,q,refs))return
  fieldRecipes.set(q,{owner:c.id,context:recipeContext(c),question:q.content,scope:recipeScope(q),
    amounts:[roles.leftAmount,roles.rightAmount],currencies:[roles.leftCurrency,roles.rightCurrency],currency:roles.currency,
    ...(roles.fieldEquivalences?{equivalences:structuredClone(roles.fieldEquivalences)}:{})})
}
function learnedFields(c:Conversation,refs:DatasetRef[],tables:DataTable[],proof:RelationProof,useEquivalences:boolean){
  if(!retaining(c)||!acceptedScope(c,refs)||!scopedQuestion(c,c.messages.at(-1),refs))return
  const matches:{request:Reconciliation,fromTurn:string,usedEquivalentFields:boolean,groups:DataColumn[][]}[]=[]
  const start=Math.max(c.editBoundary??0,c.messages.length-129)
  for(let i=c.messages.length-3;i>=start;i-=2){
    const q=c.messages[i],m=c.messages[i+1],recipe=fieldRecipes.get(q)
    if(!recipe||recipe.owner!==c.id||recipe.context!==recipeContext(c)||q.content!==recipe.question||recipeScope(q)!==recipe.scope||
      q.role!=='user'||q.undo||m?.role!=='assistant'||m.state!=='done'||!q.datasets?.length||q.datasets.some(r=>r.live||r.skipped))continue
    const prior=validRelation(m.data,q.datasets.map(r=>r.version).join(':'))?.reconciliation
    if(!prior||prior.leftAmount!==recipe.amounts[0]||prior.rightAmount!==recipe.amounts[1]||
      prior.leftCurrency!==recipe.currencies[0]||prior.rightCurrency!==recipe.currencies[1]||prior.currency!==recipe.currency||
      !same(prior.fieldEquivalences,recipe.equivalences))continue
    const amountNames=useEquivalences&&recipe.equivalences?recipe.equivalences.amounts:recipe.amounts.map(v=>[v])
    const currencyNames=useEquivalences&&recipe.equivalences?recipe.equivalences.currencies:recipe.currencies.map(v=>[v])
    function candidates(labels:string[],j:number,amount:boolean){
      const table=tables[j],keys=relationKeys(j?proof.right:proof.left)
      const present=labels.filter(label=>table.columns.some(c=>normalize(c.name)===normalize(label)))
      const fields=present.map(label=>resolve(table.columns,quote(label)))
      const supported=fields.filter((v):v is DataColumn=>!!v&&(amount?eligible(table).includes(v)&&exactNumericType.test(v.type)&&
        !keys.includes(v.name):textType.test(v.type)&&(!useEquivalences||!keys.includes(v.name))))
      return {present:present.length>0,blocked:fields.length!==supported.length,fields:[...new Set(supported)]}
    }
    const options=[...amountNames.map((v,j)=>candidates(v,j,true)),...currencyNames.map((v,j)=>candidates(v,j,false))]
    if(useEquivalences&&options.every(v=>v.present)&&options.some(v=>v.blocked))return
    const groups=options.map(v=>v.fields)
    if(groups.some(v=>v.length===0))continue
    const a=groups.slice(0,2),b=groups.slice(2)
    // Historical authority does not prove the values in a new source.
    // A complete registered recipe must cover every applicable alternative
    // in each role, without mixing conflicting recipes or currencies.
    if(groups.some(v=>v.some(c=>c.type!==v[0].type)))return
    const amounts=a.map(v=>quote(v[0].name)),currencies=b.map(v=>quote(v[0].name))
    const usedEquivalentFields=a.some((v,j)=>v[0]!==resolve(tables[j].columns,quote(recipe.amounts[j])))||
      b.some((v,j)=>v[0]!==resolve(tables[j].columns,quote(recipe.currencies[j])))
    matches.push({request:{kind:'reconcile',learned:true,amounts,currencies,currency:recipe.currency,valid:true},
      fromTurn:q.id,usedEquivalentFields,groups})
  }
  return matches.find(match=>matches.every(other=>match.request.currency===other.request.currency&&
    other.groups.every((group,i)=>group.every(field=>match.groups[i].includes(field)))))
}
// Construct bounded, same-type comparisons for explicitly requested new
// names. Nulls never satisfy equality. These are measured alongside the
// independent source totals, before any relationship can be published.
function teachComparisons(tables:DataTable[],proof:RelationProof,amounts:DataColumn[],currencies:DataColumn[]){
  const columns=tables.map(eligible)
  if(columns.some(v=>v.length>maxColumns))return
  return tables.map((_,side)=>{
    const keys=relationKeys(side?proof.right:proof.left)
    return [amounts[side],currencies[side]].flatMap((field,role)=>columns[side].filter(v=>v!==field&&v.type===field.type&&!keys.includes(v.name))
      .map(candidate=>({role,field,candidate})))
  })
}
function previousRelation(c:Conversation,refs:DatasetRef[]){
  if(!acceptedScope(c,refs)||!scopedQuestion(c,c.messages.at(-1),refs))return
  const version=refs.map(r=>r.version).join(':')
  let expected:RelationProof|undefined
  for(let i=c.messages.length-3;i>=(c.editBoundary??0);i-=2){
    const q=c.messages[i],m=c.messages[i+1],r=validRelation(m?.data,version)
    if(!scopedQuestion(c,q,refs)||m?.role!=='assistant'||m.state!=='done')return
    const request=relationRequest(q.content)
    if(request?.kind==='reconcile'&&request.learned&&!m.data&&[roleClarificationEn,roleClarificationHe].includes(m.content))continue
    if(!r||expected&&relationIdentity(expected)!==relationIdentity(r))return
    expected??=r
    if(request?.kind==='discover'&&q.id===r.acquiredTurn&&!!request.transformed===(r.version===3))return r
    if(request?.kind!=='reconcile'||!request.valid)return
  }
}
function remember(c:Conversation,refs:DatasetRef[],relation:RelationProof,tables:DataTable[],d:DataReceipt,totals:SourceTotal[],equalities:EqualityWitness[]){
  const scope=acceptedScope(c,refs),q=c.messages.at(-1)
  if(retaining(c)&&scope&&q&&scopedQuestion(c,q,refs))acquired.set(c.datasets!,{scope,index:c.messages.length-1,
    turn:q.id,question:q.content,receipt:receiptIdentity(d),relation:structuredClone(relation),tables:structuredClone(tables),totals:structuredClone(totals),equalities:structuredClone(equalities)})
  else if(c.datasets)acquired.delete(c.datasets)
}
function retained(c:Conversation,refs:DatasetRef[]){
  if(!retaining(c)){
    if(c.datasets)acquired.delete(c.datasets)
    return
  }
  const scope=acceptedScope(c,refs),saved=c.datasets&&acquired.get(c.datasets)
  let i=c.messages.length-3
  while(i>=(c.editBoundary??0)){
    const q=c.messages[i],m=c.messages[i+1],r=relationRequest(q.content)
    if(!scopedQuestion(c,q,refs)||m?.role!=='assistant'||m.state!=='done'||r?.kind!=='reconcile'||!r.learned||m.data||
      ![roleClarificationEn,roleClarificationHe].includes(m.content))break
    i-=2
  }
  const q=c.messages[i],m=c.messages[i+1]
  if(!scope||!saved||scope!==saved.scope||saved.index!==i||q?.id!==saved.turn||q.content!==saved.question||
    !scopedQuestion(c,q,refs)||!scopedQuestion(c,c.messages.at(-1),refs)||m?.role!=='assistant'||m.state!=='done'||
    !m.data||!validRelation(m.data,refs.map(r=>r.version).join(':'))||receiptIdentity(m.data)!==saved.receipt)return
  return saved
}

// A compact profile supplies only equality classes and completeness counts
// to the portable engine. The actual values remain in the data broker and
// the bounded local verification receipt.
async function profiles(table:DataTable,columns:DataColumn[],classes:Map<string,number>,h:Hooks,history:InvestigationHistory,title:string){
  const expressions=['count(*)',...columns.flatMap(c=>{
    const field=quote(c.name),present=`${field} IS NOT NULL${textType.test(c.type)?` AND trim(${field}) <> ''`:''}`
    return [`count(*) FILTER (WHERE ${present})`,`count(DISTINCT ${field}) FILTER (WHERE ${present})`,
      `min(${field}) FILTER (WHERE ${present})`,`max(${field}) FILTER (WHERE ${present})`]
  })]
  const plan=makePlan([table],`SELECT ${expressions.map((e,i)=>`${e} AS v${i+1}`).join(', ')} FROM ${table.id}`)
  const d=await h.query(plan),[population]=exact(d,plan,[table],expressions.length,1)
  const [all,...values]=d.rows[0]
  ensure(all===population&&d.columns.every((c,i)=>c==='v'+(i+1)))
  const result:CountProfile[]=columns.map((column,i)=>{
    const [present,distinct,min,max]=values.slice(i*4,i*4+4)
    ensure(count(present)&&count(distinct)&&BigInt(distinct)<=BigInt(present)&&BigInt(present)<=BigInt(population)&&
      (present==='0'?min===null&&max===null:min!==null&&max!==null))
    const signature=JSON.stringify([column.type,min,max])
    const id=classes.get(signature)??classes.size+1
    classes.set(signature,id)
    return [present,distinct,id]
  })
  history.append(title,d)
  return {population,result}
}

// Containment needs exact presence and cardinality, not equal extrema,
// column names or equal domain sizes. Counts also remain meaningful in
// tables containing several currencies.
const foreignProfileIdentity=(table:ForeignKeyTable)=>JSON.stringify(['foreign_key_profile',table.table,table.name,table.columns,
  table.fields.map(field=>[field.key,field.type])])
const foreignCheckIdentity=(tables:[ForeignKeyTable,ForeignKeyTable],group:ForeignKeyPair[])=>JSON.stringify(['foreign_key_check',
  group.map(([side,i,j])=>{
    const child=tables[side],parent=tables[side===0?1:0]
    return [child.table,child.fields[i].key,parent.table,parent.fields[j].key]
  })])
async function foreignKeyProfile(table:DataTable,columns:DataColumn[],h:Hooks,history:InvestigationHistory,title:string):Promise<ForeignKeyTable>{
  const expressions=['count(*)',...columns.flatMap(c=>{
    const field=quote(c.name),present=field+' IS NOT NULL'+(textType.test(c.type)?` AND trim(${field}) <> ''`:'')
    return [`count(*) FILTER (WHERE ${present})`,`count(DISTINCT ${field}) FILTER (WHERE ${present})`]
  })]
  const plan=makePlan([table],`SELECT ${expressions.map((e,i)=>e+' AS v'+(i+1)).join(', ')} FROM ${table.id}`)
  const d=await h.query(plan),[rows]=exact(d,plan,[table],expressions.length,1)
  const [all,...values]=d.rows[0]
  ensure(all===rows&&d.columns.every((c,i)=>c==='v'+(i+1)))
  const fields=columns.map((column,i)=>{
    const [present,distinct]=values.slice(i*2,i*2+2)
    ensure(count(present)&&count(distinct)&&BigInt(distinct)<=BigInt(present)&&BigInt(present)<=BigInt(rows)&&
      (present==='0'||distinct!=='0'))
    return {key:column.name,type:column.type,present,distinct}
  })
  const result={table:table.id,name:table.name,columns:sourceColumns(table),rows,fields}
  history.append(title,d,foreignProfileIdentity(result))
  return result
}

function foreignKeyCandidates(tables:[ForeignKeyTable,ForeignKeyTable]):ForeignKeyPair[]{
  const candidates:ForeignKeyPair[]=[]
  for(const side of [0,1] as const){
    const child=tables[side],parent=tables[side===0?1:0]
    if(child.rows==='0'||parent.rows==='0')continue
    for(const [i,field] of child.fields.entries()){
      if(field.present!==child.rows||field.distinct==='0'||BigInt(field.distinct)>BigInt(parent.rows))continue
      for(const [j,key] of parent.fields.entries()){
        if(key.present===parent.rows&&key.distinct===parent.rows&&field.type===key.type)candidates.push([side,i,j])
      }
    }
  }
  return candidates
}

const foreignJoinColumns=['child_side','child_column','parent_column','joined_rows','matched_rows']
type ForeignKeyPack={left:number[],right:number[],pairs:ForeignKeyPair[]}
const foreignKeyPackSize=3
const foreignKeyPackDomainLimit=262144n
const foreignKeyPoolBytes=64*1024*1024
const foreignKeyPoolSqlBytes=8192
const foreignKeyCurrency=/^(?:currency|currency_code|ccy|מטבע|קוד מטבע)$/iu

function foreignKeyPacks(tables:[ForeignKeyTable,ForeignKeyTable],candidates:ForeignKeyPair[]):ForeignKeyPack[]{
  const types=new Set(candidates.map(([side,i])=>tables[side].fields[i].type))
  const packs:ForeignKeyPack[]=[]
  for(const type of types){
    const pairs=candidates.filter(([side,i])=>tables[side].fields[i].type===type)
    const fields=(side:0|1)=>[...new Set(pairs.map(pair=>pair[pair[0]===side?1:2]))].sort((a,b)=>a-b)
    const left=fields(0),right=fields(1)
    for(let i=0;i<left.length;i+=foreignKeyPackSize){
      for(let j=0;j<right.length;j+=foreignKeyPackSize){
        const l=left.slice(i,i+foreignKeyPackSize),r=right.slice(j,j+foreignKeyPackSize)
        const group=pairs.filter(([side,a,b])=>l.includes(side===0?a:b)&&r.includes(side===0?b:a))
        if(group.length)packs.push({left:l,right:r,pairs:group})
      }
    }
  }
  // Independent complete profiles give an upper bound on each packed
  // domain's cardinality. Large domains use the original direct checks.
  if(packs.length>=Math.ceil(candidates.length/4)||packs.some(pack=>dataBytes(foreignPoolSql(tables,pack))>foreignKeyPoolSqlBytes||
    [pack.left,pack.right].some((fields,side)=>fields.reduce((n,i)=>n+BigInt(tables[side].fields[i].distinct),0n)>foreignKeyPackDomainLimit)))return []
  return packs
}

function canPoolForeignKeys(tables:DataTable[],refs:DatasetRef[]){
  // File views have the reader's known exact types and default collation.
  // The broker's currency guard also applies to frequency SUM and MAX;
  // retain count-only checks on currency-named sources.
  return tables.every(table=>/^t\d+$/u.test(table.id)&&/\.(?:csv|tsv)$/iu.test(table.name)&&
    !table.columns.some(column=>foreignKeyCurrency.test(column.name)))&&
    refs.reduce((n,ref)=>n+ref.files,0)===2&&refs.every(ref=>Number.isSafeInteger(ref.bytes)&&ref.bytes>=0&&
      !!ref.formats&&Object.entries(ref.formats).every(([kind,n])=>['csv','tsv'].includes(kind)&&Number.isSafeInteger(n)&&n>0)&&
      Object.values(ref.formats).reduce((n,size)=>n+size,0)===ref.files)&&refs.reduce((n,ref)=>n+ref.bytes,0)<=foreignKeyPoolBytes
}

function foreignCheckSql(tables:[ForeignKeyTable,ForeignKeyTable],group:ForeignKeyPair[]){
  return group.map(([side,i,j])=>{
    const parent=side===0?1:0,childField='l.'+quote(tables[side].fields[i].key),parentField='r.'+quote(tables[parent].fields[j].key)
    return `SELECT ${side} AS child_side, ${i} AS child_column, ${j} AS parent_column, count(*) AS joined_rows, count(${parentField}) AS matched_rows FROM ${tables[side].table} l LEFT JOIN ${tables[parent].table} r ON ${childField} = ${parentField}`
  }).join(' UNION ALL ')
}

function foreignPoolIdentity(tables:[ForeignKeyTable,ForeignKeyTable],pack:ForeignKeyPack,sql:string){
  return JSON.stringify(['foreign_key_pool',tables.map((table,i)=>[table.table,table.name,(i===0?pack.left:pack.right).map(j=>
    [j,table.fields[j].key,table.fields[j].type])]),pack.pairs,sql])
}

function foreignPoolColumns(pack:ForeignKeyPack){
  return Array.from({length:3*(pack.left.length+pack.right.length)+pack.pairs.length},(_,i)=>'v'+(i+1))
}

function foreignPoolSql(tables:[ForeignKeyTable,ForeignKeyTable],pack:ForeignKeyPack){
  // Each source field contributes to its own coordinate of the shared
  // exact typed domain. One GROUP BY retains every key from either side,
  // including keys absent from the other side, without a join or coercion.
  const fields=[pack.left,pack.right]
  const names=Array.from({length:pack.left.length+pack.right.length},(_,i)=>'f'+i)
  const coordinate=(side:number,column:number)=>(side===0?0:pack.left.length)+fields[side].indexOf(column)
  const fieldRef=(side:number,column:number)=>names[coordinate(side,column)]
  const branches=fields.flatMap((columns,side)=>columns.map(column=>{
    const table=tables[side],field=table.fields[column],key=quote(field.key)
    const present=key+' IS NOT NULL'+(textType.test(field.type)?` AND trim(${key}) <> ''`:'')
    const index=coordinate(side,column),counts=names.map((name,j)=>(index===j?'count(*)':'0')+' AS '+name)
    return `SELECT ${key} AS domain_key, ${counts.join(', ')} FROM ${table.table} WHERE ${present} GROUP BY ${key}`
  }))
  const domain=`WITH pooled_domain AS MATERIALIZED (SELECT domain_key, ${names.map(name=>`sum(${name}) AS ${name}`).join(', ')} FROM (${branches.join(' UNION ALL ')}) field_counts GROUP BY domain_key)`
  const expressions=fields.flatMap((columns,side)=>columns.flatMap(column=>{
    const field=fieldRef(side,column)
    return [`coalesce(sum(${field}), 0)`,`count(*) FILTER (WHERE ${field} > 0)`,`coalesce(max(${field}), 0)`]
  }))
  for(const [side,i,j] of pack.pairs){
    expressions.push(`coalesce(sum(${fieldRef(side,i)}) FILTER (WHERE ${fieldRef(1-side,j)} > 0), 0)`)
  }
  return `${domain} SELECT ${expressions.map((e,i)=>e+' AS v'+(i+1)).join(', ')} FROM pooled_domain`
}

function readForeignPool(tables:[ForeignKeyTable,ForeignKeyTable],pack:ForeignKeyPack,rows:(string|null)[][]):ForeignKeyCheck[]|undefined{
  if(!Array.isArray(rows)||rows.length!==1||!Array.isArray(rows[0])||rows[0].length!==foreignPoolColumns(pack).length)return
  const values=rows[0]
  if(!values.every(count))return
  let offset=0
  for(const [side,fields] of [pack.left,pack.right].entries()){
    for(const column of fields){
      const [total,distinct,max]=values.slice(offset,offset+3),profile=tables[side].fields[column]
      offset+=3
      if(total!==tables[side].rows||total!==profile.present||distinct!==profile.distinct)return
      const n=BigInt(total),d=BigInt(distinct),m=BigInt(max)
      if(d===0n||m*d<n||m>n-d+1n)return
    }
  }
  const matched=values.slice(offset)
  if(pack.pairs.some(([side],i)=>BigInt(matched[i])>BigInt(tables[side].rows)))return
  return pack.pairs.map<ForeignKeyCheck>((pair,i)=>[...pair,matched[i]])
}

const foreignProgramBytes=16*1024
const foreignProgramRows=2048n
const foreignProgramDistinct=256n
const foreignProgramColumns=['side','field_index','source_rows','present','distinct_count','max_frequency',
  ...Array.from({length:maxColumns},(_,i)=>'m'+i)]

function foreignProgramSpec(tables:[ForeignKeyTable,ForeignKeyTable],candidates:ForeignKeyPair[]){
  // This route uses only exact VARCHAR keys in small complete raw file
  // views. Numeric dictionary keys and cross-type coercion are excluded.
  if(candidates.length<=4||!tables.every(table=>/^t\d+$/u.test(table.table)&&/\.(?:csv|tsv)$/iu.test(table.name)&&
    !table.fields.some(field=>foreignKeyCurrency.test(field.key)))||
    tables.reduce((n,table)=>n+BigInt(table.rows),0n)>foreignProgramRows)return
  const fields=([0,1] as const).map(side=>[...new Set(candidates.map(pair=>pair[pair[0]===side?1:2]))].sort((a,b)=>a-b))
  if(fields.some((indices,side)=>indices.some(i=>tables[side].fields[i].type!=='VARCHAR'))||
    fields.reduce((n,indices,side)=>n+indices.reduce((sum,i)=>sum+BigInt(tables[side].fields[i].distinct),0n),0n)>foreignProgramDistinct)return
  const parents=([0,1] as const).map(side=>Array.from({length:maxColumns},(_,i)=>candidates.filter(([s,c])=>s===side&&c===i).map(pair=>pair[2])))
  const sql=tables.map((table,side)=>{
    const columns=Array.from({length:maxColumns},(_,i)=>{
      if(!fields[side].includes(i))return `CAST(NULL AS VARCHAR) AS f${i}`
      const key=quote(table.fields[i].key)
      return `CASE WHEN ${key} IS NOT NULL AND trim(${key}) <> '' THEN ${key} ELSE NULL END AS f${i}`
    })
    return `SELECT ${side} AS source_side, ${columns.join(', ')} FROM ${table.table}`
  }).join(' UNION ALL ')
  // The governed interpreter accepts nested tuples, rather than nested
  // lists. Only current structural field indices become program literals.
  const tuple=(items:string[])=>'('+items.join(', ')+(items.length?',':'')+')'
  const indices=tuple(fields.map(group=>tuple(group.map(String))))
  const directions=tuple(parents.map(group=>tuple(group.map(columns=>tuple(columns.map(String))))))
  const fieldLabels=tuple(Array.from({length:maxColumns},(_,i)=>JSON.stringify('f'+i)))
  const matchLabels=tuple(Array.from({length:maxColumns},(_,i)=>JSON.stringify('m'+i)))
  const padding=Array.from({length:maxColumns},(_,i)=>`"m${i}": None`).join(', ')
  const program=`def update(state, rows):
    fields = ${indices}
    labels = ${fieldLabels}
    if not state:
        state[16] = 0
        state[17] = 0
        for side in range(2):
            for i in fields[side]:
                state[side * 8 + i] = {}
    for row in rows:
        side = row["source_side"]
        state[16 + side] = state[16 + side] + 1
        for i in fields[side]:
            value = row[labels[i]]
            if value is not None:
                freq = state[side * 8 + i]
                freq[value] = freq.get(value, 0) + 1
    return state

def finish(state):
    fields = ${indices}
    parents = ${directions}
    labels = ${matchLabels}
    results = []
    for side in range(2):
        for i in fields[side]:
            child = state[side * 8 + i]
            values = child.values()
            summary = {"side": side, "field_index": i, "source_rows": state[16 + side], "present": sum(values), "distinct_count": len(child), "max_frequency": max(values) if len(values) else 0, ${padding}}
            for j in parents[side][i]:
                parent = state[(1 - side) * 8 + j]
                total = 0
                for value, frequency in child.items():
                    if value in parent:
                        total = total + frequency
                summary[labels[j]] = total
            results.append(summary)
    return results`
  if(dataBytes(sql)>foreignKeyPoolSqlBytes||dataBytes(program)>8192)return
  return {fields,parents,candidates,sql,program,rows:fields.reduce((n,indices)=>n+indices.length,0)}
}

type ForeignProgramSpec=NonNullable<ReturnType<typeof foreignProgramSpec>>
function foreignProgramIdentity(tables:[ForeignKeyTable,ForeignKeyTable],spec:ForeignProgramSpec,sourceBytes:number,sql:string){
  return JSON.stringify(['foreign_key_program',sourceBytes,tables.map(foreignProfileIdentity),spec.fields,spec.candidates,sql,spec.program])
}

function foreignProgramCoverage(tables:[ForeignKeyTable,ForeignKeyTable],receipt:Pick<DataReceipt,'programMode'|'inputRows'|'batches'>){
  const rows=tables.reduce((n,table)=>n+BigInt(table.rows),0n),batches=receipt.batches
  return receipt.programMode==='stream'&&receipt.inputRows===String(rows)&&typeof batches==='number'&&
    Number.isSafeInteger(batches)&&batches>0&&BigInt(batches)<=rows&&rows<=1024n*BigInt(batches)
}

function readForeignProgram(tables:[ForeignKeyTable,ForeignKeyTable],spec:ForeignProgramSpec,rows:(string|null)[][]):ForeignKeyCheck[]|undefined{
  if(!Array.isArray(rows)||rows.length!==spec.rows)return
  const measured=new Map<string,ForeignKeyCheck>()
  let offset=0
  for(const [side,fields] of spec.fields.entries()){
    for(const i of fields){
      const row=rows[offset++],profile=tables[side].fields[i]
      if(!Array.isArray(row)||row.length!==foreignProgramColumns.length)return
      const [s,field,total,present,distinct,max,...matched]=row
      if(s!==String(side)||field!==String(i)||total!==tables[side].rows||present!==total||present!==profile.present||
        distinct!==profile.distinct||!count(max))return
      const n=BigInt(present),d=BigInt(distinct),m=BigInt(max)
      if(d===0n||m*d<n||m>n-d+1n)return
      for(const [j,value] of matched.entries()){
        if(!spec.parents[side][i].includes(j)){if(value!==null)return;continue}
        if(!count(value)||BigInt(value)>n)return
        const pair:ForeignKeyPair=[side===0?0:1,i,j]
        measured.set(JSON.stringify(pair),[...pair,value])
      }
    }
  }
  if(measured.size!==spec.candidates.length)return
  const checked=spec.candidates.map(pair=>measured.get(JSON.stringify(pair))!)
  return checked.every(Boolean)?checked:undefined
}

async function discoverForeignKeys(tables:DataTable[],refs:DatasetRef[],h:Hooks,history:InvestigationHistory,t:(en:string,he:string)=>string):Promise<ForeignKeyProof|undefined>{
  const columns=tables.map(eligible)
  if(columns.some(fields=>!fields.length||fields.length>maxColumns))return
  const observed:[ForeignKeyTable,ForeignKeyTable]=[
    await foreignKeyProfile(tables[0],columns[0],h,history,t('First table: complete key counts','טבלה ראשונה: ספירות מפתחות מלאות')),
    await foreignKeyProfile(tables[1],columns[1],h,history,t('Second table: complete key counts','טבלה שנייה: ספירות מפתחות מלאות'))
  ]
  const candidates=foreignKeyCandidates(observed),measured=new Map<string,ForeignKeyCheck>()
  const poolEligible=canPoolForeignKeys(tables,refs),sourceBytes=refs.reduce((n,ref)=>n+ref.bytes,0)
  if(candidates.length)h.phase('Checking complete foreign-key candidates in both directions','אימות מפתחות זרים אפשריים בשני הכיוונים')
  const spec=poolEligible&&sourceBytes<=foreignProgramBytes?foreignProgramSpec(observed,candidates):undefined
  if(spec){
    h.signal.throwIfAborted()
    const plan=makePlan(tables,spec.sql)
    plan.program=spec.program
    let d:DataReceipt|undefined
    try{d=await h.query(plan)}catch(error){
      h.signal.throwIfAborted()
      const code=error instanceof Error?error.message:String(error)
      if(!['data_sql_complex','data_sql_function'].includes(code))throw error
      await h.check()
    }
    if(d){
      const counts=exact(d,plan,tables,foreignProgramColumns.length,spec.rows),checked=readForeignProgram(observed,spec,d.rows)
      ensure(same(counts,observed.map(side=>side.rows))&&same(d.columns,foreignProgramColumns)&&
        d.plan.program===spec.program&&foreignProgramCoverage(observed,d)&&checked)
      history.append(t('Complete current text-key frequencies and containment','שכיחויות מלאות של מפתחות טקסט והכלה'),
        d,foreignProgramIdentity(observed,spec,sourceBytes,d.sql))
      return {version:3,tables:observed,checked,sourceBytes}
    }
  }
  const packs=poolEligible?foreignKeyPacks(observed,candidates):[]
  let pooled=0
  for(const pack of packs){
    h.signal.throwIfAborted()
    const plan=makePlan(tables,foreignPoolSql(observed,pack))
    let d:DataReceipt
    try{d=await h.query(plan)}catch(error){
      h.signal.throwIfAborted()
      const code=error instanceof Error?error.message:String(error)
      if(!['data_sql_complex','data_sql_function'].includes(code))throw error
      await h.check()
      break
    }
    const columns=foreignPoolColumns(pack),counts=exact(d,plan,tables,columns.length,1),result=readForeignPool(observed,pack,d.rows)
    ensure(same(counts,observed.map(side=>side.rows))&&same(d.columns,columns)&&result)
    history.append(t('Complete typed foreign-key containment checks','אימות מלא של הכלת מפתחות זרים לפי סוג'),d,foreignPoolIdentity(observed,pack,d.sql))
    for(const check of result)measured.set(JSON.stringify(check.slice(0,3)),check)
    pooled++
  }
  const remaining=candidates.filter(pair=>!measured.has(JSON.stringify(pair)))
  for(let offset=0;offset<remaining.length;offset+=4){
    const group=remaining.slice(offset,offset+4),sql=foreignCheckSql(observed,group)
    const plan=makePlan(tables,sql),d=await h.query(plan),counts=exact(d,plan,tables,foreignJoinColumns.length,group.length)
    ensure(same(counts,observed.map(side=>side.rows))&&same(d.columns,foreignJoinColumns))
    for(const pair of group){
      const found=d.rows.filter(row=>same(row.slice(0,3),pair.map(String)))
      const [side]=pair
      ensure(found.length===1&&found[0][3]===observed[side].rows&&count(found[0][4])&&BigInt(found[0][4])<=BigInt(observed[side].rows))
      measured.set(JSON.stringify(pair),[...pair,found[0][4]])
    }
    history.append(t('Complete foreign-key containment checks','אימות מלא של הכלת מפתחות זרים'),d,foreignCheckIdentity(observed,group))
  }
  const checked=candidates.map(pair=>measured.get(JSON.stringify(pair))!)
  ensure(checked.every(Boolean))
  return pooled?{version:2,tables:observed,checked,pooled}:{version:1,tables:observed,checked}
}

// Reconstruct the entire candidate set and cross-check persisted native
// profile and join steps. A later authored financial request must remeasure
// its selected direction in the current source before computing amounts.
export function verifiedForeignKeys(d:DataReceipt|undefined){
  if(!d)return
  const proof=d.verification?.foreignKey,steps=d.investigation?.steps
  if(!proof||proof.version!==1&&proof.version!==2&&proof.version!==3||typeof d.version!=='string'||!d.version||!d.complete||
    d.limited||d.approximate||d.fallback||d.verification?.relation||d.verification?.foreignReconciliation||
    !Array.isArray(d.citations)||d.citations.length||
    !Array.isArray(proof.tables)||proof.tables.length!==2||!Array.isArray(proof.checked)||!Array.isArray(steps)||
    d.investigation?.stop||!Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<steps.length)return
  const validTable=(table:ForeignKeyTable)=>table&&typeof table.table==='string'&&tableId.test(table.table)&&
    typeof table.name==='string'&&!!table.name&&count(table.rows)&&Number.isSafeInteger(table.columns)&&
    Array.isArray(table.fields)&&table.fields.length>=1&&table.fields.length<=maxColumns&&table.columns>=table.fields.length&&
    table.fields.every(field=>field&&typeof field.key==='string'&&!!normalize(field.key)&&field.key.length<=128&&!/[\p{C}]/u.test(field.key)&&
      typeof field.type==='string'&&(textType.test(field.type)||exactNumericType.test(field.type))&&
      count(field.present)&&count(field.distinct)&&BigInt(field.distinct)<=BigInt(field.present)&&BigInt(field.present)<=BigInt(table.rows)&&
      (field.present==='0'||field.distinct!=='0'))&&new Set(table.fields.map(field=>normalize(field.key))).size===table.fields.length
  const tables=proof.tables
  if(!tables.every(validTable)||tables[0].table===tables[1].table)return
  const candidates=foreignKeyCandidates(tables)
  if(proof.checked.length!==candidates.length)return
  const spec=proof.version===3?foreignProgramSpec(tables,candidates):undefined
  if(proof.version===3&&(!spec||!Number.isSafeInteger(proof.sourceBytes)||proof.sourceBytes<0||proof.sourceBytes>foreignProgramBytes))return
  const packs=proof.version===2?foreignKeyPacks(tables,candidates):[],pooled=proof.version===2?proof.pooled:0
  if(proof.version===2&&(!tables.every(table=>/^t\d+$/u.test(table.table)&&/\.(?:csv|tsv)$/iu.test(table.name))||
    !Number.isSafeInteger(pooled)||pooled<1||pooled>packs.length))return
  const expectedPacked=packs.slice(0,pooled),packedPairs=new Set(expectedPacked.flatMap(pack=>pack.pairs.map(pair=>JSON.stringify(pair))))
  const remaining=spec?[]:candidates.filter(pair=>!packedPairs.has(JSON.stringify(pair)))
  if(steps.length!==2+(spec?1:pooled+Math.ceil(remaining.length/4)))return
  const verifiedStep=(step:NonNullable<DataReceipt['investigation']>['steps'][number],scope:ForeignKeyTable[],columns:string[],
    rows:(string|null)[][],identity:string)=>
    step&&!step.limited&&!step.approximate&&!step.preview&&typeof step.sql==='string'&&!!step.sql&&
    step.operationKey===identity&&step.total===String(rows.length)&&same(step.columns,columns)&&same(step.rows,rows)&&
    Array.isArray(step.counts)&&step.counts.length===scope.length&&
    scope.every(table=>step.counts.some(c=>c&&c.id===table.table&&c.rows===table.rows))&&Array.isArray(step.sources)&&
    step.sources.every(source=>typeof source==='string')&&step.sources.length===new Set(scope.map(table=>table.name)).size&&
    same([...new Set(step.sources)].sort(),[...new Set(scope.map(table=>table.name))].sort())
  for(const [side,table] of tables.entries()){
    const values=[table.rows,...table.fields.flatMap(field=>[field.present,field.distinct])]
    if(!verifiedStep(steps[side],[table],values.map((_,i)=>'v'+(i+1)),[values],foreignProfileIdentity(table)))return
  }
  for(const [index,pair] of candidates.entries()){
    const check=proof.checked[index]
    if(!Array.isArray(check)||check.length!==4||!same(check.slice(0,3),pair)||!count(check[3])||BigInt(check[3])>BigInt(tables[pair[0]].rows))return
  }
  const checked=new Map(proof.checked.map(check=>[JSON.stringify(check.slice(0,3)),check]))
  let lastPlan:string|undefined
  if(proof.version===3&&spec){
    const step=steps[2],result=step&&readForeignProgram(tables,spec,step.rows)
    if(!result||!same(result,proof.checked)||!verifiedStep(step,tables,foreignProgramColumns,step.rows,
      foreignProgramIdentity(tables,spec,proof.sourceBytes,step.sql))||step.program!==spec.program||!foreignProgramCoverage(tables,step))return
    if(d.plan?.program!==spec.program||d.inputRows!==step.inputRows||d.programMode!==step.programMode||d.batches!==step.batches)return
    lastPlan=spec.sql
  }
  for(const [i,pack] of expectedPacked.entries()){
    const step=steps[2+i],result=step&&readForeignPool(tables,pack,step.rows)
    if(!result||!verifiedStep(step,tables,foreignPoolColumns(pack),step.rows,foreignPoolIdentity(tables,pack,step.sql))||
      !result.every(check=>same(check,checked.get(JSON.stringify(check.slice(0,3))))))return
    lastPlan=foreignPoolSql(tables,pack)
  }
  for(let offset=0;offset<remaining.length;offset+=4){
    const group=remaining.slice(offset,offset+4)
    const expected=group.map(pair=>checked.get(JSON.stringify(pair))!).map(([side,i,j,matched])=>[String(side),String(i),String(j),tables[side].rows,matched])
    const step=steps[2+pooled+offset/4]
    // A UNION ALL may return its independent aggregate rows in any order.
    if(!step||!Array.isArray(step.rows)||!step.rows.every(row=>Array.isArray(row)&&row.every(v=>typeof v==='string'))||
      !verifiedStep({...step,rows:[...step.rows].sort()},tables,foreignJoinColumns,expected.sort(),
        foreignCheckIdentity(tables,group)))return
    lastPlan=foreignCheckSql(tables,group)
  }
  const last=steps.at(-1)!
  if(!same(d.columns,last.columns)||!same(d.rows,last.rows)||!same(d.counts,last.counts)||!same(d.sources,last.sources)||d.sql!==last.sql)return
  if(proof.version!==1&&(d.plan?.sql!==lastPlan||d.total!==last.total||d.matched!==d.total))return
  const matches=proof.checked.filter(([side,,,matched])=>matched===tables[side].rows).map(([side,i,j,matched])=>{
    const child=tables[side],parent=tables[side===0?1:0],childField=child.fields[i],parentField=parent.fields[j]
    return {child,childField,parent,parentField,matched,unusedParentKeys:String(BigInt(parent.rows)-BigInt(childField.distinct))}
  })
  return {tables,candidates:candidates.length,matches}
}

const financialForeignHelp=(t:(en:string,he:string)=>string)=>t(
  'First discover foreign keys across all rows. Then explicitly name the child table, its key, amount and currency field, and the parent table, its key, expected amount and currency field. For example: Reconcile child "Payments.csv" key "InvoiceRef" amount "PaidMinor" currency field "Currency" with parent "Invoices.csv" key "InvoiceId" expected amount "ExpectedMinor" currency field "CCY" using the discovered foreign key in USD minor units across all rows.',
  'תחילה גלו מפתחות זרים בכל השורות. אחר כך ציינו במפורש את טבלת הילד, המפתח, עמודת הסכום ועמודת המטבע, ואת טבלת האב, המפתח, עמודת הסכום הצפוי ועמודת המטבע. לדוגמה: התאם ילד "Payments.csv" מפתח "InvoiceRef" סכום "PaidMinor" עמודת מטבע "Currency" מול אב "Invoices.csv" מפתח "InvoiceId" סכום צפוי "ExpectedMinor" עמודת מטבע "CCY" לפי המפתח הזר שנמצא ב USD ביחידות משנה בכל השורות.')

function previousForeignKeys(c:Conversation,refs:DatasetRef[]){
  const [q,m]=c.messages.slice(-3,-1)
  if(!acceptedScope(c,refs)||!scopedQuestion(c,c.messages.at(-1),refs)||c.messages.length-3<(c.editBoundary??0)||
    !scopedQuestion(c,q,refs)||relationRequest(q.content)?.kind!=='foreign_key'||m?.role!=='assistant'||m.state!=='done'||
    m.data?.version!==refs.map(r=>r.version).join(':'))return
  const verified=verifiedForeignKeys(m.data)
  const proof=m.data?.verification?.foreignKey
  if(proof?.version===3&&(!refs.every(ref=>Number.isSafeInteger(ref.bytes)&&ref.bytes>=0)||proof.sourceBytes!==refs.reduce((n,ref)=>n+ref.bytes,0)))return
  if(verified)return {...verified,acquiredTurn:q.id}
}

const foreignMoneyProfileColumns=['side','population','key_present','key_distinct','valid_rows','total_minor']
const foreignMoneyJoinColumns=['joined_child_rows','matched_child_rows']
const foreignMoneySummaryColumns=['parent_joined','parents_with_child','unused_parents','grouped_child_rows','child_total_minor',
  'parent_total_minor','unused_parent_expected_minor','difference_minor','equal_parents','different_parents','absolute_difference_minor',
  'child_excess_minor','parent_excess_minor','unused_different','detail_rows']
const foreignMoneyDetailColumns=['parent_key','child_rows','child_total_minor','parent_expected_minor','difference_minor']
const foreignMoneyCombinedDetailColumns=foreignMoneyDetailColumns.map(name=>'detail_'+name)
const foreignMoneyCombinedColumns=['row_kind',...foreignMoneySummaryColumns,...foreignMoneyCombinedDetailColumns]
const foreignMoneyDetailLimit=32
const foreignMoneySides=(proof:ForeignReconciliationProof)=>[proof.child,proof.parent]
// Reconstruct the original wire order. Native journal serialization can
// reorder object members; receipts already published use this fixed order.
function foreignMoneyIdentity(proof:ForeignReconciliationProof,stage:string){
  const side=({table,name,key,type,rows,distinct,amount,amountType,currencyField,currencyType}:ForeignReconciliationSide)=>
    ({table,name,key,type,rows,distinct,amount,amountType,currencyField,currencyType})
  const {version,acquiredTurn,currency,child,parent}=proof
  return JSON.stringify(['foreign_reconciliation',stage,{version,acquiredTurn,currency,child:side(child),parent:side(parent)}])
}
const sqlField=(key:string,alias?:string)=>(alias?alias+'.':'')+quote(key)
const intAmount=(key:string,alias?:string)=>`CAST(${sqlField(key,alias)} AS HUGEINT)`
function foreignMoneySql(proof:ForeignReconciliationProof){
  const [child,parent]=foreignMoneySides(proof)
  const profile=foreignMoneySides(proof).map((side,i)=>{
    const key=quote(side.key),amount=intAmount(side.amount)
    const present=key+' IS NOT NULL'+(textType.test(side.type)?` AND trim(${key}) <> ''`:'')
    const valid=`${quote(side.amount)} = ${amount} AND ${quote(side.currencyField)} = '${proof.currency}'`
    return `SELECT ${i} AS side, count(*) AS population, count(*) FILTER (WHERE ${present}) AS key_present, count(DISTINCT ${key}) FILTER (WHERE ${present}) AS key_distinct, count(*) FILTER (WHERE ${valid}) AS valid_rows, sum(${amount}) FILTER (WHERE ${valid}) AS total_minor FROM ${side.table}`
  }).join(' UNION ALL ')
  const cKey=sqlField(child.key,'c'),pKey=sqlField(parent.key,'p')
  const containment=`SELECT count(*) AS joined_child_rows, count(${pKey}) AS matched_child_rows FROM ${child.table} c LEFT JOIN ${parent.table} p ON ${cKey} = ${pKey}`
  // Collapse the child rows before joining. The parent is the left side and
  // remains complete, including parent keys with no child rows.
  const grouped=`(SELECT ${quote(child.key)} AS match_key, count(*) AS child_rows, sum(${intAmount(child.amount)}) AS child_minor FROM ${child.table} GROUP BY ${quote(child.key)})`
  const joined=` FROM ${parent.table} p LEFT JOIN ${grouped} g ON ${pKey} = g.match_key`
  const actual='coalesce(g.child_minor, CAST(0 AS HUGEINT))',expected=intAmount(parent.amount,'p'),delta=`(${actual} - ${expected})`
  const unused='g.match_key IS NULL',different=`${delta} <> 0`,detail=`${unused} OR ${different}`
  const expressions=['count(*)','count(g.match_key)',`count(*) FILTER (WHERE ${unused})`,'sum(coalesce(g.child_rows, 0))',
    `sum(${actual})`,`sum(${expected})`,`coalesce(sum(${expected}) FILTER (WHERE ${unused}), CAST(0 AS HUGEINT))`,`sum(${delta})`,
    `count(*) FILTER (WHERE ${delta} = 0)`,`count(*) FILTER (WHERE ${different})`,`sum(abs(${delta}))`,
    `sum(CASE WHEN ${delta} > 0 THEN ${delta} ELSE 0 END)`,`sum(CASE WHEN ${delta} < 0 THEN -${delta} ELSE 0 END)`,
    `count(*) FILTER (WHERE ${unused} AND ${different})`,`count(*) FILTER (WHERE ${detail})`]
  const summary=`SELECT ${expressions.map((e,i)=>`${e} AS ${foreignMoneySummaryColumns[i]}`).join(', ')}${joined}`
  const detailSql=`SELECT ${pKey} AS parent_key, coalesce(g.child_rows, 0) AS child_rows, ${actual} AS child_total_minor, ${expected} AS parent_expected_minor, ${delta} AS difference_minor${joined} WHERE ${detail} ORDER BY ${pKey} LIMIT ${foreignMoneyDetailLimit}`
  // The same current joined rows support both the complete aggregate and
  // its bounded ordered witnesses. The independent source and containment
  // queries above remain separate. No prior numerical result is reused.
  const materialized=`WITH joined_money AS MATERIALIZED (SELECT ${pKey} AS parent_key, coalesce(g.child_rows, 0) AS child_rows, ${actual} AS child_total_minor, ${expected} AS parent_expected_minor, ${delta} AS difference_minor, g.match_key AS matched_key${joined})`
  const missing='matched_key IS NULL',unequal='difference_minor <> 0',witness=`${missing} OR ${unequal}`
  const combinedExpressions=['count(*)','count(matched_key)',`count(*) FILTER (WHERE ${missing})`,'sum(child_rows)',
    'sum(child_total_minor)','sum(parent_expected_minor)',`coalesce(sum(parent_expected_minor) FILTER (WHERE ${missing}), CAST(0 AS HUGEINT))`,'sum(difference_minor)',
    'count(*) FILTER (WHERE difference_minor = 0)',`count(*) FILTER (WHERE ${unequal})`,'sum(abs(difference_minor))',
    'sum(CASE WHEN difference_minor > 0 THEN difference_minor ELSE 0 END)','sum(CASE WHEN difference_minor < 0 THEN -difference_minor ELSE 0 END)',
    `count(*) FILTER (WHERE ${missing} AND ${unequal})`,`count(*) FILTER (WHERE ${witness})`]
  const nullFields=(fields:string[])=>fields.map(field=>`NULL AS ${field}`).join(', ')
  const combinedSummary=`SELECT 0 AS row_kind, ${combinedExpressions.map((e,i)=>`${e} AS ${foreignMoneySummaryColumns[i]}`).join(', ')}, ${nullFields(foreignMoneyCombinedDetailColumns)} FROM joined_money`
  const combinedDetail=`SELECT 1 AS row_kind, ${nullFields(foreignMoneySummaryColumns)}, ${foreignMoneyDetailColumns.map((field,i)=>`${field} AS ${foreignMoneyCombinedDetailColumns[i]}`).join(', ')} FROM (SELECT ${foreignMoneyDetailColumns.join(', ')} FROM joined_money WHERE ${witness} ORDER BY parent_key LIMIT ${foreignMoneyDetailLimit}) money_detail`
  return {profile,containment,summary,detail:detailSql,summary_detail:`${materialized} ${combinedSummary} UNION ALL ${combinedDetail} ORDER BY row_kind, detail_parent_key`}
}

function validForeignMoneySide(side:ForeignReconciliationSide){
  const label=(s:unknown):s is string=>typeof s==='string'&&!!normalize(s)&&s.length<=128&&!/[\p{C}]/u.test(s)
  return side&&Object.keys(side).length===10&&typeof side.table==='string'&&tableId.test(side.table)&&typeof side.name==='string'&&!!side.name&&
    label(side.key)&&label(side.amount)&&label(side.currencyField)&&new Set([side.key,side.amount,side.currencyField].map(normalize)).size===3&&
    typeof side.type==='string'&&(textType.test(side.type)||exactNumericType.test(side.type))&&typeof side.amountType==='string'&&exactNumericType.test(side.amountType)&&
    typeof side.currencyType==='string'&&textType.test(side.currencyType)&&count(side.rows)&&count(side.distinct)&&
    BigInt(side.distinct)>0n&&BigInt(side.distinct)<=BigInt(side.rows)
}
const signedValue=(n:unknown):n is string=>typeof n==='string'&&signed.test(n)&&BigInt(n)>=-(1n<<127n)&&BigInt(n)<(1n<<127n)

function splitForeignMoneyCombined(rows:(string|null)[][]){
  const [summary,...detail]=rows,width=1+foreignMoneySummaryColumns.length
  if(!summary||summary[0]!=='0'||summary.length!==foreignMoneyCombinedColumns.length||summary.slice(width).some(v=>v!==null)||
    detail.length>foreignMoneyDetailLimit||detail.some(row=>row[0]!=='1'||row.length!==foreignMoneyCombinedColumns.length||
      row.slice(1,width).some(v=>v!==null)))return
  return {summary:summary.slice(1,width),detail:detail.map(row=>row.slice(width))}
}

// Native evidence from the independent source profiles, selected key check,
// grouped summary and bounded detail is verified both now and after reload.
function foreignMoneyEvidence(proof:ForeignReconciliationProof,steps:NonNullable<DataReceipt['investigation']>['steps']){
  const [child,parent]=foreignMoneySides(proof)
  const operation=(i:number,stage:string,columns:string[],rows:number)=>{
    const step=steps[i]
    return step&&!step.limited&&!step.approximate&&!step.preview&&typeof step.sql==='string'&&!!step.sql&&
      step.operationKey===foreignMoneyIdentity(proof,stage)&&same(step.columns,columns)&&Array.isArray(step.rows)&&step.rows.length===rows&&
      step.total===String(rows)&&step.rows.every(row=>Array.isArray(row)&&row.length===columns.length)&&
      Array.isArray(step.counts)&&step.counts.length===2&&[child,parent].every(side=>step.counts.some(c=>c&&c.id===side.table&&c.rows===side.rows))&&
      Array.isArray(step.sources)&&same([...step.sources].sort(),[...new Set([child.name,parent.name])].sort())?step.rows:undefined
  }
  const profiles=operation(0,'profile',foreignMoneyProfileColumns,2)
  if(!profiles)return
  const direct=foreignMoneySides(proof).map((side,i)=>{
    const rows=profiles.filter(v=>v[0]===String(i))
    const row=rows[0]
    return rows.length===1&&row[1]===side.rows&&row[2]===side.rows&&row[3]===side.distinct&&row[4]===side.rows&&signedValue(row[5])?row[5]:undefined
  })
  if(direct.some(v=>v===undefined))return
  const containment=operation(1,'containment',foreignMoneyJoinColumns,1)
  if(!containment||!same(containment,[[child.rows,child.rows]]))return
  const fused=proof.version===2&&steps[2]?.operationKey===foreignMoneyIdentity(proof,'summary_detail')
  const combinedRows=fused&&steps.length===3&&Array.isArray(steps[2].rows)&&steps[2].rows.length>=1&&steps[2].rows.length<=1+foreignMoneyDetailLimit?
    operation(2,'summary_detail',foreignMoneyCombinedColumns,steps[2].rows.length):undefined
  const combined=combinedRows?splitForeignMoneyCombined(combinedRows):undefined
  if(fused&&!combined)return
  const summary=combined?.summary??operation(2,'summary',foreignMoneySummaryColumns,1)?.[0]
  if(!summary)return
  const [joined,used,unused,childRows,actual,expected,unusedExpected,difference,equal,different,absolute,childExcess,parentExcess,unusedDifferent,detailCount]=summary
  if(joined!==parent.rows||used!==child.distinct||childRows!==child.rows||actual!==direct[0]||expected!==direct[1]||
    ![unused,equal,different,unusedDifferent,detailCount].every(count)||![actual,expected,unusedExpected,difference,absolute,childExcess,parentExcess].every(signedValue))return
  const [all,linked,missing,eq,neq,missingNeq,witnesses]=[joined,used,unused,equal,different,unusedDifferent,detailCount].map(v=>BigInt(v!))
  const [a,b,missingTotal,delta,abs,positive,negative]=[actual,expected,unusedExpected,difference,absolute,childExcess,parentExcess].map(v=>BigInt(v!))
  if(linked+missing!==all||eq+neq!==all||missingNeq>missing||missingNeq>neq||witnesses!==neq+missing-missingNeq||
    witnesses>all||delta!==a-b||positive<0n||negative<0n||positive-negative!==delta||positive+negative!==abs||
    (neq===0n)!==(abs===0n)||missing===0n&&missingTotal!==0n)return
  const shown=Number(witnesses>BigInt(foreignMoneyDetailLimit)?BigInt(foreignMoneyDetailLimit):witnesses)
  if(!fused&&steps.length!==(shown?4:3))return
  const detail=combined?.detail??(shown?operation(3,'detail',foreignMoneyDetailColumns,shown):[])
  if(!detail||detail.length!==shown)return
  const keys=new Set<string>()
  let observedMissing=0n,observedMissingNeq=0n,observedNeq=0n,observedRows=0n,observedMissingTotal=0n,observedPositive=0n,observedNegative=0n
  for(const [key,rows,actual,expected,delta] of detail){
    if(typeof key!=='string'||!key||keys.has(key)||!count(rows)||!signedValue(actual)||!signedValue(expected)||!signedValue(delta))return
    keys.add(key)
    const n=BigInt(rows),a=BigInt(actual),b=BigInt(expected),d=BigInt(delta)
    if(d!==a-b||n===0n&&a!==0n||n>0n&&d===0n)return
    observedRows+=n
    if(n===0n){observedMissing++;observedMissingTotal+=b;if(d!==0n)observedMissingNeq++}
    if(d!==0n)observedNeq++
    if(d>0n)observedPositive+=d
    if(d<0n)observedNegative-=d
  }
  if(observedRows>BigInt(child.rows)||observedMissing>missing||observedNeq>neq||observedMissingNeq>missingNeq||observedPositive>positive||observedNegative>negative)return
  if(BigInt(shown)===witnesses&&(observedMissing!==missing||observedNeq!==neq||observedMissingNeq!==missingNeq||
    observedMissingTotal!==missingTotal||observedPositive!==positive||observedNegative!==negative))return
  return {joined:joined!,used:used!,unused:unused!,childRows:childRows!,actual:actual!,expected:expected!,unusedExpected:unusedExpected!,
    difference:difference!,equal:equal!,different:different!,absolute:absolute!,childExcess:childExcess!,parentExcess:parentExcess!,detailCount:detailCount!,detail}
}

export function verifiedForeignReconciliation(d:DataReceipt|undefined){
  const proof=d?.verification?.foreignReconciliation,steps=d?.investigation?.steps
  if(!d||!proof||Object.keys(proof).length!==5||proof.version!==1&&proof.version!==2||!validForeignMoneySide(proof.child)||!validForeignMoneySide(proof.parent)||proof.child.table===proof.parent.table||
    proof.child.type!==proof.parent.type||proof.parent.distinct!==proof.parent.rows||BigInt(proof.child.distinct)>BigInt(proof.parent.rows)||
    typeof proof.acquiredTurn!=='string'||!proof.acquiredTurn||typeof proof.currency!=='string'||!(/^[A-Z]{3}$/u.test(proof.currency))||
    typeof d.version!=='string'||!d.version||!d.complete||d.limited||d.approximate||d.fallback||d.verification?.foreignKey||d.verification?.relation||
    !Array.isArray(d.citations)||d.citations.length||!Array.isArray(steps)||d.investigation?.stop||
    !Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<steps.length)return
  const result=foreignMoneyEvidence(proof,steps)
  if(!result)return
  const last=steps.at(-1)!,sql=foreignMoneySql(proof)
  const fused=proof.version===2&&last.operationKey===foreignMoneyIdentity(proof,'summary_detail')
  if(!same(d.columns,last.columns)||!same(d.rows,last.rows)||!same(d.counts,last.counts)||!same(d.sources,last.sources)||
    d.sql!==last.sql||d.plan?.sql!==(fused?sql.summary_detail:result.detail.length?sql.detail:sql.summary)||d.total!==last.total||d.matched!==d.total)return
  return {...result,proof}
}

export function foreignEvidenceWarning(d:DataReceipt,locale:Locale){
  if(d.verification?.foreignReconciliation&&!verifiedForeignReconciliation(d))return locale==='he'?
    'ראיות ההתאמה הכספית השמורות אינן זמינות להצגה.':'Saved financial reconciliation evidence is unavailable for display.'
  if(d.verification?.foreignKey&&!verifiedForeignKeys(d))return locale==='he'?
    'ראיות המפתחות הזרים השמורות אינן זמינות להצגה.':'Saved foreign-key evidence is unavailable for display.'
}

// An authored export can reuse one adjacent, previously verified financial
// turn. Keep the original discovery, financial roles and current source
// scope together, even after the journal has been restored.
export function exportableForeignReconciliation(c:Conversation,refs:DatasetRef[]){
  const [discovery,discovered,finance,answer,request]=c.messages.slice(-5)
  if(!acceptedScope(c,refs)||c.messages.length-5<(c.editBoundary??0)||!scopedQuestion(c,request,refs)||!foreignReconciliationExportRequest(request.content)||
    request.mode==='chat'||request.mode==='build'||request.attachments?.length||finance?.attachments?.length||discovery?.attachments?.length||
    !scopedQuestion(c,finance,refs)||!scopedQuestion(c,discovery,refs)||relationRequest(discovery.content)?.kind!=='foreign_key'||
    discovered?.role!=='assistant'||discovered.state!=='done'||discovered.undo||discovered.writing||discovered.version||
    answer?.role!=='assistant'||answer.state!=='done'||answer.undo||answer.writing||answer.version||!answer.data||answer.data.pendingReport||
    discovered.data?.version!==answer.data.version||answer.data.version!==refs.map(r=>r.version).join(':'))return
  const prior=verifiedForeignKeys(discovered.data),observed=verifiedForeignReconciliation(answer.data),authored=relationRequest(finance.content)
  if(!prior||!observed||observed.proof.acquiredTurn!==discovery.id||authored?.kind!=='foreign_reconcile'||!authored.roles||
    authored.currency!==observed.proof.currency)return
  const field=(raw:string)=>normalize(raw.slice(1,-1).replaceAll('""','"'))
  const [child,parent]=foreignMoneySides(observed.proof)
  if(![child,parent].every((side,i)=>{
    const role=authored.roles![i]
    return (role.table===side.table||role.table===side.name)&&field(role.key)===normalize(side.key)&&
      field(role.amount)===normalize(side.amount)&&field(role.currencyField)===normalize(side.currencyField)
  }))return
  const matches=prior.matches.filter(m=>m.child.table===child.table&&m.child.name===child.name&&m.child.rows===child.rows&&
    m.childField.key===child.key&&m.childField.type===child.type&&m.childField.distinct===child.distinct&&
    m.parent.table===parent.table&&m.parent.name===parent.name&&m.parent.rows===parent.rows&&
    m.parentField.key===parent.key&&m.parentField.type===parent.type&&m.parentField.distinct===parent.distinct)
  if(matches.length===1)return {receipt:answer.data,observed}
}

async function foreignReconcile(c:Conversation,refs:DatasetRef[],request:ForeignReconciliation,tables:DataTable[],h:Hooks,
  history:InvestigationHistory,t:(en:string,he:string)=>string){
  const prior=previousForeignKeys(c,refs),roles=request.roles
  const missing=t('No matching foreign-key discovery is verified in the immediately preceding source turn. Discover foreign keys across all rows and then specify the intended direction and financial fields.',
    'לא נמצא גילוי מפתח זר מאומת מתאים בתור המקור הקודם. גלו מפתחות זרים בכל השורות ואחר כך ציינו את הכיוון המבוקש ואת העמודות הכספיות.')
  const rejected=t('The specified child and parent keys do not identify exactly one previously verified direction, or the financial fields are unsupported. Check the explicit table and column names.',
    'מפתחות הילד והאב שצוינו אינם מזהים כיוון יחיד שאומת בעבר, או שהעמודות הכספיות אינן נתמכות. בדקו את שמות הטבלאות והעמודות המפורשים.')
  if(!prior||!roles||!(/^[A-Z]{3}$/u.test(request.currency)))return {content:missing}
  const selected=roles.map(role=>{
    const matches=tables.filter(table=>table.name===role.table||table.id===role.table)
    if(matches.length!==1)return
    const table=matches[0],columns=eligible(table),key=resolve(table.columns,role.key),amount=resolve(table.columns,role.amount),currency=resolve(table.columns,role.currencyField)
    if(!key||!amount||!currency||new Set([key,amount,currency]).size!==3||![key,amount,currency].every(col=>columns.includes(col))||
      !exactNumericType.test(amount.type)||!textType.test(currency.type))return
    return {table,key,amount,currency}
  })
  const [child,parent]=selected
  if(!child||!parent||child.table===parent.table)return {content:rejected}
  const matches=prior.matches.filter(match=>match.child.table===child.table.id&&match.child.name===child.table.name&&
    match.childField.key===child.key.name&&match.childField.type===child.key.type&&match.parent.table===parent.table.id&&
    match.parent.name===parent.table.name&&match.parentField.key===parent.key.name&&match.parentField.type===parent.key.type)
  if(matches.length!==1)return {content:rejected}
  const match=matches[0]
  const side=(source:NonNullable<typeof child>,profile:ForeignKeyTable,key:ForeignKeyField):ForeignReconciliationSide=>({table:source.table.id,
    name:source.table.name,key:source.key.name,type:source.key.type,rows:profile.rows,distinct:key.distinct,
    amount:source.amount.name,amountType:source.amount.type,currencyField:source.currency.name,currencyType:source.currency.type})
  const proof:ForeignReconciliationProof={version:2,acquiredTurn:prior.acquiredTurn,currency:request.currency,
    child:side(child,match.child,match.childField),parent:side(parent,match.parent,match.parentField)}
  const scope=[child.table,parent.table],populations=[proof.child.rows,proof.parent.rows],sql=foreignMoneySql(proof)
  await h.check()
  async function measure(stage:keyof typeof sql,columns:string[],rows:number|undefined,title:string){
    h.signal.throwIfAborted()
    const plan=makePlan(scope,sql[stage]),d=await h.query(plan),size=rows??d.rows.length
    ensure(rows!==undefined||stage==='summary_detail'&&size>=1&&size<=1+foreignMoneyDetailLimit)
    const sizes=exact(d,plan,scope,columns.length,size)
    ensure(same(sizes,populations)&&same(d.columns,columns))
    history.append(title,d,foreignMoneyIdentity(proof,stage))
    return d.rows
  }
  h.phase('Checking key counts, integer amounts and currency independently','אימות עצמאי של ספירות המפתחות, סכומים שלמים ומטבע')
  const profile=await measure('profile',foreignMoneyProfileColumns,2,t('Independent key counts and exact source totals','ספירות מפתחות וסכומי מקור מדויקים באופן עצמאי'))
  for(const [i,side] of foreignMoneySides(proof).entries()){
    const rows=profile.filter(row=>row[0]===String(i)),row=rows[0]
    ensure(rows.length===1&&row[1]===side.rows&&row[2]===side.rows&&row[3]===side.distinct&&count(row[4]))
    if(row[4]!==side.rows){
      await h.check()
      return {content:t('Reconciliation withheld. Some source rows have missing or noninteger amounts or a currency different from the explicitly requested currency.',
        'ההתאמה לא פורסמה. בחלק משורות המקור חסרים סכומים או שהם אינם שלמים, או שהמטבע שונה מהמטבע שהוגדר.')}
    }
    ensure(signedValue(row[5]))
  }
  h.phase('Rechecking the selected foreign-key direction','אימות מחדש של כיוון המפתח הזר שנבחר')
  const containment=await measure('containment',foreignMoneyJoinColumns,1,t('Complete child-to-parent containment','הכלה מלאה של מפתחות ילד באב'))
  ensure(same(containment,[[proof.child.rows,proof.child.rows]]))
  h.phase('Grouping exact child amounts for each parent key','קיבוץ סכומי הילד המדויקים לכל מפתח אב')
  try{
    await measure('summary_detail',foreignMoneyCombinedColumns,undefined,t('Complete parent coverage, monetary identity and bounded detail',
      'כיסוי מלא של מפתחות האב, הזהות הכספית ופירוט מוגבל'))
  }catch(error){
    h.signal.throwIfAborted()
    // Only an explicit native SQL capability refusal permits the known
    // split computation. Unsafe numeric, source, authorization and proof
    // errors still withhold the result through the ordinary error path.
    const code=error instanceof Error?error.message:String(error)
    if(!['data_sql_complex','data_sql_function'].includes(code))throw error
    await h.check()
    const summary=await measure('summary',foreignMoneySummaryColumns,1,t('Complete parent coverage and monetary identity','כיסוי מלא של מפתחות האב והזהות הכספית'))
    const detailCount=summary[0][14]
    ensure(count(detailCount)&&BigInt(detailCount)<=BigInt(proof.parent.rows))
    const shown=Number(BigInt(detailCount)>BigInt(foreignMoneyDetailLimit)?BigInt(foreignMoneyDetailLimit):BigInt(detailCount))
    if(shown)await measure('detail',foreignMoneyDetailColumns,shown,t('Bounded detail of mismatched or unused parent keys','פירוט מוגבל של מפתחות אב עם הפרש או ללא ילד'))
  }
  const result=foreignMoneyEvidence(proof,history.steps)
  ensure(result)
  const {actual,expected,difference,absolute,childExcess,parentExcess,equal,different,used,unused,unusedExpected,detailCount}=result
  const shown=result.detail.length
  const content=t(
    `Reconciled ${proof.child.rows} child rows from ${name(proof.child.name)} · ${name(proof.child.key)} against all ${proof.parent.rows} parent rows from ${name(proof.parent.name)} · ${name(proof.parent.key)} in ${proof.currency} minor units.\n\nChild total · ${name(proof.child.amount)}: **${actual}**. Parent expected total · ${name(proof.parent.amount)}: **${expected}**.\n\nDifference (child minus parent): **${difference}**. Total absolute difference per parent: **${absolute}**. Child excess: **${childExcess}**. Parent excess: **${parentExcess}**. Equal parent amounts: **${equal}**. Different parent amounts: **${different}**.\n\nEvery child row matched exactly one parent (0 unmatched). ${used} parent keys have child rows and ${unused} have none. The expected total for these unused parents is **${unusedExpected}**; they are included in the comparison with a child contribution of zero. Both source totals and currency were independently checked on every row. ${shown?`The detail shows ${shown} of ${detailCount} parent keys with an amount difference or no child rows, ordered by parent key.`:'There are no parent keys with an amount difference or missing child rows.'}`,
    `הותאמו ${proof.child.rows} שורות ילד מ־${name(proof.child.name)} · ${name(proof.child.key)} מול כל ${proof.parent.rows} שורות האב מ־${name(proof.parent.name)} · ${name(proof.parent.key)} ביחידות משנה של ${proof.currency}.\n\nסכום הילד · ${name(proof.child.amount)}: **${actual}**. סכום האב הצפוי · ${name(proof.parent.amount)}: **${expected}**.\n\nהפרש (ילד פחות אב): **${difference}**. סכום ההפרשים המוחלטים לכל מפתח אב: **${absolute}**. עודף ילד: **${childExcess}**. עודף אב: **${parentExcess}**. סכומי אב שווים: **${equal}**. סכומי אב שונים: **${different}**.\n\nלכל שורת ילד נמצאה התאמה אחת באב (0 שורות ללא התאמה). ל־${used} מפתחות אב יש שורות ילד ול־${unused} אין. סכום האב הצפוי עבור המפתחות ללא ילד הוא **${unusedExpected}**; הם נכללו בהשוואה עם סכום ילד של אפס. סכומי שני המקורות והמטבע אומתו באופן עצמאי בכל שורה. ${shown?`הפירוט מציג ${shown} מתוך ${detailCount} מפתחות אב עם הפרש או ללא שורות ילד, לפי סדר מפתח האב.`:'אין מפתחות אב עם הפרש או ללא שורות ילד.'}`)
  return {content:content+'\n\n'+t('To save this verified reconciliation, ask “Export this grouped reconciliation as Excel” or “Export this grouped reconciliation as Word”.',
    'כדי לשמור את ההתאמה המאומתת, בקשו ״ייצא את ההתאמה המקובצת לאקסל״ או ״ייצא את ההתאמה המקובצת לוורד״.'),proof}
}

function foreignKeyAnswer(proof:ForeignKeyProof,t:(en:string,he:string)=>string){
  const matches=proof.checked.filter(([side,,,matched])=>matched===proof.tables[side].rows)
  const coverage=t(`Checked ${proof.checked.length} complete candidate directions across ${proof.tables[0].fields.length} of ${proof.tables[0].columns} and ${proof.tables[1].fields.length} of ${proof.tables[1].columns} exact supported source columns.`,
    `אומתו ${proof.checked.length} כיווני התאמה אפשריים ב־${proof.tables[0].fields.length} מתוך ${proof.tables[0].columns} וב־${proof.tables[1].fields.length} מתוך ${proof.tables[1].columns} עמודות מקור נתמכות.`)
  if(!matches.length)return t('No complete single-column foreign-key containment was observed among the supported candidates.','לא נמצאה הכלת מפתח זר מלאה בעמודה אחת בין המועמדים הנתמכים.')+'\n\n'+coverage
  const title=matches.length===1?t('One complete foreign-key containment was observed.','נמצאה הכלת מפתח זר מלאה אחת.'):
    t(`${matches.length} complete foreign-key containments were observed. More than one candidate direction remains possible.`,`נמצאו ${matches.length} הכלות מפתח זר מלאות. יותר מכיוון התאמה אפשרי אחד נותר.`)
  const details=matches.map(([side,i,j,matched])=>{
    const child=proof.tables[side],parent=proof.tables[side===0?1:0],c=child.fields[i],p=parent.fields[j]
    return t(`**${name(child.name)} · ${name(c.key)} → ${name(parent.name)} · ${name(p.key)}**\n${matched} of ${child.rows} child rows have exactly one parent match; ${c.distinct} distinct child keys, ${parent.rows} unique parent keys, ${BigInt(parent.rows)-BigInt(c.distinct)} unused parent keys.`,
      `**${name(child.name)} · ${name(c.key)} → ${name(parent.name)} · ${name(p.key)}**\nל־${matched} מתוך ${child.rows} שורות הילד נמצאה התאמה אחת במפתח האב; ${c.distinct} מפתחות ילד שונים, ${parent.rows} מפתחות אב יחידים, ו־${BigInt(parent.rows)-BigInt(c.distinct)} מפתחות אב ללא שורת ילד.`)
  })
  return [title,coverage,...details,t('These matches establish observed structural inclusion in the selected source versions. Confirm the intended business relationship before use. Composite keys require a separate analysis.',
    'ההתאמות מעידות על הכלה מבנית שנצפתה בגרסאות המקור שנבחרו. יש לאשר את הקשר העסקי המבוקש לפני השימוש. מפתחות מורכבים מחייבים ניתוח נפרד.'),financialForeignHelp(t)].join('\n\n')
}

function candidatePairs(e:Evidence):Pair[]{
  if(e.leftRows!==e.rightRows||BigInt(e.leftRows)<2n)return []
  return e.left.flatMap(([present,distinct,signature],i)=>present!==e.leftRows||distinct!==e.leftRows?[]:
    e.right.flatMap(([p,d,s],j):Pair[]=>p===e.rightRows&&d===e.rightRows&&s===signature?[[i,j]]:[]))
}
async function resolvePairs(e:Evidence,expected:Pair[],h:Hooks){
  const result=await invoke<Resolution>('relation_state',{observation:e})
  h.signal.throwIfAborted()
  const matching=e.proof.filter(p=>p[2]===e.leftRows).map(([i,j])=>[i,j]),pending=expected.filter(pair=>!e.proof.some(p=>p[0]===pair[0]&&p[1]===pair[1]))
  const status=pending.length?'pending':matching.length===1?'unique':matching.length?'ambiguous':'none'
  ensure(result?.ok&&result.version==='relation.exact/1'&&result.status===status&&same(result.candidates,expected)&&
    same(result.pending,pending)&&same(result.matching,matching)&&same(result.selected,status==='unique'?matching[0]:null))
  return result
}

// A complete two-component bijection necessarily preserves the exact scalar
// marginals and cannot contain a unique component after scalar search failed.
// The product of marginal cardinalities must also bound the population.
function potentialMappings(e:Evidence):Mapping[]{
  if(e.leftRows!==e.rightRows||BigInt(e.leftRows)<2n)return []
  const n=BigInt(e.leftRows),usable=([present,distinct]:CountProfile)=>present===e.leftRows&&BigInt(distinct)>1n&&BigInt(distinct)<n
  const compatible=(a:CountProfile,b:CountProfile)=>usable(a)&&usable(b)&&a[1]===b[1]&&a[2]===b[2]
  const candidates:Mapping[]=[]
  for(const [i,a] of e.left.entries())for(const [j,b] of e.left.entries()){
    if(i>=j||!usable(a)||!usable(b)||BigInt(a[1])*BigInt(b[1])<n)continue
    for(const [p,c] of e.right.entries())for(const [q,d] of e.right.entries()){
      if(p!==q&&compatible(a,c)&&compatible(b,d))candidates.push([i,j,p,q])
    }
  }
  return candidates
}
const tupleId=(side:number,a:number,b:number):TupleId=>[side,Math.min(a,b),Math.max(a,b)]
function tupleRequirements(potential:Mapping[]){
  const ids=new Map<string,TupleId>()
  for(const [i,j,p,q] of potential)for(const tuple of [tupleId(0,i,j),tupleId(1,p,q)])ids.set(tuple.join(','),tuple)
  return [...ids.values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2])
}
async function resolveComposite(e:CompositeEvidence,potential:Mapping[],required:TupleId[],h:Hooks){
  const result=await invoke<CompositeResolution>('relation_state',{observation:e})
  h.signal.throwIfAborted()
  const tupleProof=new Map(e.tuples.map(([s,i,j,count])=>[tupleId(s,i,j).join(','),count]))
  const pendingTuples=required.filter(id=>!tupleProof.has(id.join(',')))
  const candidates=pendingTuples.length?[]:potential.filter(([i,j,p,q])=>tupleProof.get(tupleId(0,i,j).join(','))===e.leftRows&&
    tupleProof.get(tupleId(1,p,q).join(','))===e.rightRows)
  const checked=new Set(e.proof.map(p=>p.slice(0,4).join(',')))
  const matching=e.proof.filter(p=>p[4]===e.leftRows).map(p=>p.slice(0,4))
  const pending=candidates.filter(m=>!checked.has(m.join(',')))
  const status=pendingTuples.length||pending.length?'pending':matching.length===1?'unique':matching.length?'ambiguous':'none'
  ensure(result?.ok&&result.version==='relation.exact/2'&&result.status===status&&same(result.requiredTuples,required)&&
    same(result.pendingTuples,pendingTuples)&&same(result.candidates,candidates)&&same(result.pending,pending)&&same(result.matching,matching)&&
    same(result.selected,status==='unique'?matching[0]:null))
  return result
}
async function discoverComposite(e:Evidence,tables:DataTable[],columns:DataColumn[][],h:Hooks,history:InvestigationHistory,t:(en:string,he:string)=>string){
  const potential=potentialMappings(e)
  if(!potential.length)return
  const composite:CompositeEvidence={leftRows:e.leftRows,rightRows:e.rightRows,left:e.left,right:e.right,tuples:[],proof:[]}
  const required=tupleRequirements(potential)
  await resolveComposite(composite,potential,required,h)
  h.phase('Checking complete candidate two-column keys','אימות מפתחות אפשריים בני שתי עמודות')
  for(const side of [0,1]){
    const tuples=required.filter(id=>id[0]===side),table=tables[side],fields=columns[side]
    for(let offset=0;offset<tuples.length;offset+=4){
      const group=tuples.slice(offset,offset+4)
      const sql=group.map(([,i,j])=>{
        const keys=[quote(fields[i].name),quote(fields[j].name)].join(', ')
        return `SELECT ${i} AS first_column, ${j} AS second_column, count(*) AS distinct_keys FROM (SELECT ${keys} FROM ${table.id} GROUP BY ${keys}) AS key_group`
      }).join(' UNION ALL ')
      const plan=makePlan([table],sql),d=await h.query(plan),[population]=exact(d,plan,[table],3,group.length)
      ensure(population===e.leftRows&&same(d.columns,['first_column','second_column','distinct_keys']))
      for(const [side,i,j] of group){
        const rows=d.rows.filter(row=>row[0]===String(i)&&row[1]===String(j))
        ensure(rows.length===1&&count(rows[0][2])&&BigInt(rows[0][2])>0n&&BigInt(rows[0][2])<=BigInt(population))
        composite.tuples.push([side,i,j,rows[0][2]])
      }
      history.append(t('Complete distinct two-column key counts: ','מספר מפתחות מלאים בני שתי עמודות: ')+
        group.map(([,i,j])=>name(fields[i].name)+' + '+name(fields[j].name)).join(' · '),d)
    }
  }
  const proposed=await resolveComposite(composite,potential,required,h)
  if(proposed.candidates.length>maxCompositeChecks)return {limited:true as const,tuples:required.length,candidates:proposed.candidates.length}
  h.phase('Checking complete two-column key correspondences','אימות התאמות מלאות של מפתחות בני שתי עמודות')
  for(let offset=0;offset<proposed.candidates.length;offset+=4){
    const group=proposed.candidates.slice(offset,offset+4)
    const sql=group.map(([i,j,p,q])=>{
      const a=columns[0],b=columns[1],lk=[i,j].map(k=>'l.'+quote(a[k].name)),rk=[p,q].map(k=>'r.'+quote(b[k].name))
      return `SELECT ${i} AS left_first, ${j} AS left_second, ${p} AS right_first, ${q} AS right_second, count(*) AS left_rows, count(${rk[0]}) AS matched_rows FROM ${tables[0].id} l LEFT JOIN ${tables[1].id} r ON ${lk[0]} = ${rk[0]} AND ${lk[1]} = ${rk[1]}`
    }).join(' UNION ALL ')
    const plan=makePlan(tables,sql),d=await h.query(plan),populations=exact(d,plan,tables,6,group.length)
    ensure(same(populations,[e.leftRows,e.rightRows])&&same(d.columns,['left_first','left_second','right_first','right_second','left_rows','matched_rows']))
    for(const m of group){
      const rows=d.rows.filter(row=>same(row.slice(0,4),m.map(String)))
      ensure(rows.length===1&&rows[0][4]===e.leftRows&&count(rows[0][5])&&BigInt(rows[0][5])<=BigInt(e.leftRows))
      composite.proof.push([...m,rows[0][5]])
    }
    history.append(t('Full two-column domain check','אימות מלא של תחומי מפתחות בני שתי עמודות'),d)
  }
  const result=await resolveComposite(composite,potential,required,h)
  return {limited:false as const,tuples:required.length,candidates:proposed.candidates.length,result}
}

// Unknown, differently encoded integer identifiers can share an exact affine
// domain. Extrema fix both possible slopes; an all-row sum identity rejects
// impossible maps before joins. Exact squared-distance moments are another
// necessary condition; even both moments together never prove overlap.
type AffineProfile=[string,string,string,string,string,(string|null)?]
type AffinePair=[number,number,number,string,string,string]
type AffineEvidence={affineKeys:true,leftRows:string,rightRows:string,left:AffineProfile[],right:AffineProfile[],proof:[number,number,number,string][]}
type AffineResolution={ok:true,version:'relation.exact/3',status:Resolution['status'],selected:AffinePair|null,candidates:AffinePair[],pending:AffinePair[],matching:AffinePair[]}
const affineColumns=(table:DataTable)=>eligible(table).filter(c=>affineInteger.test(c.type))
const magnitude=(v:bigint)=>v<0n?-v:v
function gcd(a:bigint,b:bigint):bigint{while(b){const next=a%b;a=b;b=next}return a}
function squaredDistance(profile:AffineProfile,reverse:boolean){
  if(profile[5]===null||profile[5]===undefined)return
  const origin=BigInt(profile[reverse?3:2])
  return BigInt(profile[5])-2n*origin*BigInt(profile[4])+BigInt(profile[0])*origin*origin
}
function affineCandidates(e:AffineEvidence,withSquares=true):AffinePair[]{
  const n=BigInt(e.leftRows)
  if(e.leftRows!==e.rightRows||n<3n||n>populationBound)return []
  const qualified=(v:AffineProfile)=>v[0]===e.leftRows&&v[1]===e.leftRows&&BigInt(v[3])>BigInt(v[2])
  const possible:AffinePair[]=[]
  for(const [i,l] of e.left.entries())for(const [j,r] of e.right.entries()){
    if(!qualified(l)||!qualified(r))continue
    const dx=BigInt(l[3])-BigInt(l[2]),dy=BigInt(r[3])-BigInt(r[2]),d=gcd(dx,dy),q=dx/d
    for(const reverse of [0,1]){
      const p=(reverse?-dy:dy)/d,b=q*BigInt(r[reverse?3:2])-p*BigInt(l[2])
      if(p*BigInt(l[4])+b*n!==q*BigInt(r[4]))continue
      if(withSquares){
        const a=squaredDistance(l,!!reverse),z=squaredDistance(r,false),q2=q*q,p2=p*p
        // Coprime p,q make the division test exactly equivalent to the
        // cross-multiplied condition without oversized intermediate values.
        if(a!==undefined&&z!==undefined&&(a%q2!==0n||z%p2!==0n||a/q2!==z/p2))continue
      }
      possible.push([i,j,reverse,String(p),String(b),String(q)])
    }
  }
  return possible
}
async function resolveAffine(e:AffineEvidence,expected:AffinePair[],h:Hooks){
  const result=await invoke<AffineResolution>('relation_state',{observation:e})
  h.signal.throwIfAborted()
  const checked=(m:AffinePair)=>e.proof.find(p=>same(p.slice(0,3),m.slice(0,3)))
  const matching=expected.filter(m=>checked(m)?.[3]===e.leftRows),pending=expected.filter(m=>!checked(m))
  const status=pending.length?'pending':matching.length===1?'unique':matching.length?'ambiguous':'none'
  ensure(result?.ok&&result.version==='relation.exact/3'&&result.status===status&&same(result.candidates,expected)&&same(result.pending,pending)&&
    same(result.matching,matching)&&same(result.selected,status==='unique'?matching[0]:null))
  return result
}
async function numericProfiles(table:DataTable,columns:DataColumn[],h:Hooks,history:InvestigationHistory,title:string,withSquares:boolean):Promise<{population:string,result:AffineProfile[],withSquares:boolean}>{
  // Derive each bounded integer column exactly once as a nullable HUGEINT.
  // Cast is injective on the admitted integer subset, so distinct counts are
  // unchanged. Squaring only this guarded value is safe for rejected rows
  // whose unbounded original magnitude would overflow.
  const projections=columns.map((column,i)=>{
    const key=quote(column.name),value=`CAST(${key} AS HUGEINT)`,admitted=`${key} BETWEEN -${keyBound} AND ${keyBound} AND ${key} = ${value}`
    return `CASE WHEN ${admitted} THEN ${value} ELSE NULL END AS k${i}`
  })
  const expressions=['count(*)',...columns.flatMap((column,i)=>{
    if(withSquares){
      const k=`k${i}`
      return [`count(${k})`,`count(DISTINCT ${k})`,`min(${k})`,`max(${k})`,`sum(${k})`,`sum(${k} * ${k})`]
    }
    const key=quote(column.name),value=`CAST(${key} AS HUGEINT)`,admitted=`${key} BETWEEN -${keyBound} AND ${keyBound} AND ${key} = ${value}`
    return [`count(*)`,`count(DISTINCT ${key})`,`min(${value})`,`max(${value})`,`sum(${value})`].map(v=>`${v} FILTER (WHERE ${admitted})`)
  })]
  const source=withSquares?`(SELECT ${projections.join(', ')} FROM ${table.id}) profile`:table.id
  const plan=makePlan([table],`SELECT ${expressions.map((e,i)=>`${e} AS v${i+1}`).join(', ')} FROM ${source}`)
  let d:DataReceipt
  try{d=await h.query(plan)}catch(e){
    h.signal.throwIfAborted()
    if(!withSquares||!/^data_(?:numeric|types|sql|sql_function|sql_complex)$/u.test(e instanceof Error?e.message:String(e)))throw e
    await h.check()
    return numericProfiles(table,columns,h,history,title,false)
  }
  const [population]=exact(d,plan,[table],expressions.length,1),[all,...values]=d.rows[0]
  ensure(population===all&&BigInt(population)<=populationBound&&d.columns.every((c,i)=>c==='v'+(i+1)))
  const result:AffineProfile[]=columns.map((_,i)=>{
    const width=withSquares?6:5,[present,distinct,min,max,sum,squares]=values.slice(i*width,(i+1)*width)
    ensure(count(present)&&count(distinct)&&BigInt(distinct)<=BigInt(present)&&BigInt(present)<=BigInt(population))
    if(present==='0'){
      ensure(distinct==='0'&&min===null&&max===null&&sum===null&&(!withSquares||squares===null))
      return withSquares?[present,distinct,'0','0','0','0']:[present,distinct,'0','0','0']
    }
    ensure(distinct!=='0'&&min!==null&&max!==null&&sum!==null&&signed.test(min)&&signed.test(max)&&signed.test(sum)&&
      BigInt(min)<=BigInt(max)&&magnitude(BigInt(min))<=keyBound&&magnitude(BigInt(max))<=keyBound&&
      BigInt(min)*BigInt(present)<=BigInt(sum)&&BigInt(sum)<=BigInt(max)*BigInt(present))
    const result:AffineProfile=[present,distinct,min,max,sum]
    if(withSquares){
      ensure(squares!==null&&signed.test(squares))
      const s=BigInt(squares),n=BigInt(present),lo=BigInt(min),hi=BigInt(max),maxAbs=magnitude(lo)>magnitude(hi)?magnitude(lo):magnitude(hi)
      const span2=(hi-lo)**2n
      result.push(squares)
      ensure(s>=0n&&s<=n*maxAbs**2n&&[false,true].every(reverse=>{
        const distance=squaredDistance(result,reverse)!
        return distance>=span2&&distance<=n*span2
      }))
    }
    return result
  })
  history.append(title,d)
  return {population,result,withSquares}
}
const coefficient=(s:string)=>`CAST('${s}' AS HUGEINT)`
function transformedSource(table:DataTable,column:DataColumn,side:number,law:[string,string,string],fields:string[]=[]){
  const raw=`CAST(${quote(column.name)} AS HUGEINT)`,key=side===0?`${coefficient(law[0])} * ${raw} + ${coefficient(law[1])}`:`${coefficient(law[2])} * ${raw}`
  return `(SELECT ${key} AS match_key${fields.length?', '+fields.join(', '):''} FROM ${table.id}) ${side===0?'l':'r'}`
}
export const transformLabel=(law:[string,string,string])=>`${law[2]} × y = ${law[0]} × x + (${law[1]})`
async function discoverAffineKeys(tables:DataTable[],h:Hooks,history:InvestigationHistory,t:(en:string,he:string)=>string,withSquares=true){
  const columns=tables.map(affineColumns)
  if(columns.some(v=>!v.length||v.length>maxColumns))return {content:t(
    'Transformed-key discovery requires one to eight exact integer columns per table. No relationship was established.',
    'גילוי מפתחות מותמרים מחייב עמודת מספרים שלמים מדויקת אחת עד שמונה בכל טבלה. לא נקבע קשר.')}
  const l=await numericProfiles(tables[0],columns[0],h,history,t('First-table integer bounds and moments','גבולות ומומנטים שלמים בטבלה הראשונה'),withSquares)
  const r=await numericProfiles(tables[1],columns[1],h,history,t('Second-table integer bounds and moments','גבולות ומומנטים שלמים בטבלה השנייה'),withSquares)
  const e:AffineEvidence={affineKeys:true,leftRows:l.population,rightRows:r.population,left:l.result,right:r.result,proof:[]}
  const candidates=affineCandidates(e),pruned=affineCandidates(e,false).length-candidates.length
  await resolveAffine(e,candidates,h)
  if(candidates.length>maxCompositeChecks)return {content:t('The complete transformed-key search exceeds its verification budget. No unique correspondence was established.',
    'חיפוש המפתחות המותמרים חורג מתקציב האימות המלא. לא נקבעה התאמה יחידה.')}
  h.phase('Checking every possible exact transformation','אימות כל התמרה מדויקת אפשרית')
  for(let offset=0;offset<candidates.length;offset+=2){
    const group=candidates.slice(offset,offset+2)
    const sql=group.map(([i,j,reverse,p,b,q])=>`SELECT ${i} AS left_column, ${j} AS right_column, ${reverse} AS reversed, count(*) AS left_rows, count(r.match_key) AS matched_rows FROM ${transformedSource(tables[0],columns[0][i],0,[p,b,q])} LEFT JOIN ${transformedSource(tables[1],columns[1][j],1,[p,b,q])} ON l.match_key = r.match_key`).join(' UNION ALL ')
    const plan=makePlan(tables,sql),d=await h.query(plan),populations=exact(d,plan,tables,5,group.length)
    ensure(same(populations,[l.population,r.population])&&same(d.columns,['left_column','right_column','reversed','left_rows','matched_rows']))
    for(const [i,j,reverse] of group){
      const rows=d.rows.filter(row=>same(row.slice(0,3),[i,j,reverse].map(String)))
      ensure(rows.length===1&&rows[0][3]===e.leftRows&&count(rows[0][4])&&BigInt(rows[0][4])<=BigInt(e.leftRows))
      e.proof.push([i,j,reverse,rows[0][4]])
    }
    history.append(t('Complete transformed-domain overlaps','חפיפות מלאות של תחומי ערכים מותמרים'),d)
  }
  const result=await resolveAffine(e,candidates,h)
  if(result.status!=='unique'||!result.selected)return {content:result.status==='ambiguous'?t(
    `More than one complete exact transformed correspondence was found (${result.matching.length}). A unique structural key cannot be inferred.`,
    `נמצאה יותר מהתאמת מפתחות מותמרת מדויקת אחת (${result.matching.length}). לא ניתן להסיק מפתח מבני יחיד.`):t(
    'No unique complete exact transformed correspondence was established within the supported integer columns, value bounds and affine family.',
    'לא נמצאה התאמת מפתחות מותמרת מדויקת ויחידה בעמודות השלמות, בגבולות הערכים ובמשפחת הקשרים הנתמכים.')}
  const [i,j,,p,b,q]=result.selected
  const side=(index:number,k:number):RelationSide=>({table:tables[index].id,name:tables[index].name,key:columns[index][k].name,type:columns[index][k].type,
    eligible:columns[index].length,columns:sourceColumns(tables[index])})
  return {proof:{version:3 as const,left:side(0,i),right:side(1,j),population:l.population,candidates:candidates.length,transform:[p,b,q] as [string,string,string],
    ...(l.withSquares&&r.withSquares?{squaredPruned:pruned}:{})}}
}

export async function relationTurn(c:Conversation,request:Request,refs:DatasetRef[],locale:Locale,h:Hooks){
  if(!retaining(c))for(const q of c.messages.slice(-129))if(fieldRecipes.get(q)?.owner===c.id)fieldRecipes.delete(q)
  const t=(en:string,he:string)=>locale==='he'?he:en
  const help=t('Select two complete local tables. Ask: Discover how the two tables relate across all rows.',
    'בחרו שתי טבלאות מקומיות מלאות. בקשו: גלה את הקשר בין שתי הטבלאות בכל השורות.')
  const reconcileHelp=t('After discovering a unique key correspondence, specify the two amount fields in the displayed table order, the currency and its two fields. For example: Reconcile "InvoiceCents" with "PaidMinor" using the discovered key in USD minor units; currency fields "Currency" and "CCY". To retain names observed equal on all source rows for later authorized use, append "; learn equivalent field names".',
    'לאחר גילוי התאמת מפתחות יחידה, ציינו את עמודות הסכום לפי סדר הטבלאות ואת המטבע ועמודותיו. לדוגמה: התאם "InvoiceCents" מול "PaidMinor" לפי המפתח שנלמד ב USD ביחידות משנה; עמודות מטבע "Currency" ו "CCY". כדי לשמור שמות שנמצאו שווים בכל שורות המקור לשימוש מורשה בהמשך, הוסיפו "; למד שמות עמודות שקולים".')
  const roleHelp=t(roleClarificationEn,roleClarificationHe)
  if(request.kind==='reconcile'&&!request.valid)return {content:reconcileHelp}
  if(request.kind==='foreign_reconcile'&&!request.roles)return {content:financialForeignHelp(t)}
  if(refs.some(r=>r.live||r.skipped)||!refs.length||refs.reduce((n,r)=>n+r.files,0)>2)return {content:help}
  const history=new InvestigationHistory()
  async function publish(content:string,proof?:RelationProof|ForeignKeyProof|ForeignReconciliationProof,tables?:DataTable[],totals:SourceTotal[]=[],equalities:EqualityWitness[]=[]){
    await h.check()
    h.signal.throwIfAborted()
    if(!history.last)return {content}
    const relation=proof&&'left' in proof?proof:undefined,foreignKey=proof&&'tables' in proof?proof:undefined,
      foreignReconciliation=proof&&'child' in proof?proof:undefined
    const d:DataReceipt={...history.last,cached:history.cached,complete:history.complete,peakBytes:history.peakBytes,
      elapsedMs:history.elapsedMs,executionBudget:history.executionBudget,warnings:[...history.warnings],
      verification:{...h.summary(),...(relation?{relation}:{}),...(foreignKey?{foreignKey}:{}),...(foreignReconciliation?{foreignReconciliation}:{})},investigation:{steps:history.steps}}
    if(foreignKey)ensure(verifiedForeignKeys(d))
    if(foreignReconciliation)ensure(verifiedForeignReconciliation(d))
    h.record(d)
    if(relation&&tables)remember(c,refs,relation,tables,d,totals,equalities)
    return {content,data:d}
  }
  try{
    const saved=request.kind==='reconcile'?retained(c,refs):undefined
    const previous=request.kind==='reconcile'?previousRelation(c,refs):undefined
    if(request.kind==='reconcile'&&!previous)return {content:reconcileHelp}
    if(request.kind==='reconcile'&&request.learned&&!retaining(c))return {content:roleHelp}
    let proof:RelationProof,tables:DataTable[],retainedTotals:SourceTotal[]=[],retainedEqualities:EqualityWitness[]=[]
    if(saved&&previous&&relationIdentity(previous)===relationIdentity(saved.relation)){
      await h.check()
      tables=saved.tables
      retainedTotals=saved.totals
      retainedEqualities=saved.equalities
      proof={...saved.relation,reused:true}
      delete proof.reconciliation
    }else{
      h.phase('Discovering complete relational domains','גילוי תחומי הערכים בטבלאות')
      const catalog=await h.inspect()
      if(catalog.version!==refs.map(r=>r.version).join(':'))throw Error('data_changed')
      if(!completeCatalog(catalog,refs))return {content:help}
      tables=catalog.tables
      if(request.kind==='foreign_reconcile'){
        const result=await foreignReconcile(c,refs,request,tables,h,history,t)
        return result.proof?await publish(result.content,result.proof):{content:result.content}
      }
      if(request.kind==='foreign_key'){
        const result=await discoverForeignKeys(tables,refs,h,history,t)
        if(!result)return {content:t(
          `Complete single-column foreign-key discovery supports one to eight eligible exact columns per table; found ${eligible(tables[0]).length} and ${eligible(tables[1]).length}.`,
          `גילוי מלא של מפתח זר בעמודה אחת תומך בעמודה מתאימה מדויקת אחת עד שמונה בכל טבלה; נמצאו ${eligible(tables[0]).length} ו־${eligible(tables[1]).length}.`)}
        return await publish(foreignKeyAnswer(result,t),result)
      }
      if(request.kind==='discover'&&request.transformed||previous?.version===3){
        // A legacy receipt must reproduce its recorded first-moment check
        // count when independently authenticated after restoration.
        const transformed=await discoverAffineKeys(tables,h,history,t,!previous||previous.squaredPruned!==undefined)
        if(!transformed.proof)return await publish(transformed.content!)
        proof={...transformed.proof,acquiredTurn:previous?.acquiredTurn??c.messages.at(-1)!.id}
        if(previous&&relationIdentity(previous)!==relationIdentity(proof))return {content:t('The previous transformed key correspondence could not be authenticated. Discover it again.',
          'לא ניתן היה לאמת את התאמת המפתחות המותמרת הקודמת. בקשו לגלות אותה שוב.')}
        if(request.kind==='discover')return await publish(t(
          `**${name(proof.left.name)} · ${name(proof.left.key)} (x) ↔ ${name(proof.right.name)} · ${name(proof.right.key)} (y)**\n\nExact identifier transformation: ${transformLabel(proof.transform!)}. Every one of the ${proof.population} observed keys has a unique match under this transformation. Checked ${proof.candidates} possible transformations among ${proof.left.eligible} and ${proof.right.eligible} supported integer columns.${proof.squaredPruned? ` Exact squared-distance moments excluded ${proof.squaredPruned} other transformations before overlap checks.`:''} Confirm the business meaning before use; the transformation applies only to identifiers. Specify both amount and currency fields in table order to reconcile.`,
          `**${name(proof.left.name)} · ${name(proof.left.key)} (x) ↔ ${name(proof.right.name)} · ${name(proof.right.key)} (y)**\n\nהתמרת מזהים מדויקת: ${transformLabel(proof.transform!)}. לכל אחד מ־${proof.population} המפתחות שנצפו נמצאה התאמה יחידה בהתמרה זו. נבדקו ${proof.candidates} התמרות אפשריות בעמודות מספרים שלמים נתמכות.${proof.squaredPruned? ` מומנטים ריבועיים מדויקים של מרחק פסלו ${proof.squaredPruned} התמרות נוספות לפני בדיקות החפיפה.`:''} יש לאשר משמעות עסקית לפני שימוש; ההתמרה חלה על מזהים בלבד. ציינו עמודות סכום ומטבע לפי סדר הטבלאות.`),proof,tables)
      }else{
      const [left,right]=tables,lc=eligible(left),rc=eligible(right)
      if(!lc.length||!rc.length||lc.length>maxColumns||rc.length>maxColumns)return {content:t(
        `Exact one- and two-column discovery supports one to eight eligible columns per table; found ${lc.length} and ${rc.length}. No relationship was established.`,
        `גילוי מדויק של מפתח בעמודה אחת או שתיים תומך בעמודה מתאימה אחת עד שמונה בכל טבלה; נמצאו ${lc.length} ו־${rc.length}. לא נקבע קשר.`)}
      const classes=new Map<string,number>(),l=await profiles(left,lc,classes,h,history,t('Left table key profiles','בדיקת מפתחות בטבלה הראשונה')),
        r=await profiles(right,rc,classes,h,history,t('Right table key profiles','בדיקת מפתחות בטבלה השנייה'))
      const e:Evidence={leftRows:l.population,rightRows:r.population,left:l.result,right:r.result,proof:[]}
      const candidates=candidatePairs(e)
      await resolvePairs(e,candidates,h)
      // Group disjoint exact overlap checks within the native SQL join cap.
      h.phase('Checking every candidate key across both complete tables','אימות כל מפתח אפשרי בשתי הטבלאות המלאות')
      for(let offset=0;offset<candidates.length;offset+=4){
        const group=candidates.slice(offset,offset+4)
        const sql=group.map(([i,j])=>`SELECT ${i} AS left_column, ${j} AS right_column, count(*) AS left_rows, count(r.${quote(rc[j].name)}) AS matched_rows FROM ${left.id} l LEFT JOIN ${right.id} r ON l.${quote(lc[i].name)} = r.${quote(rc[j].name)}`).join(' UNION ALL ')
        const plan=makePlan(tables,sql),d=await h.query(plan),counts=exact(d,plan,tables,4,group.length)
        ensure(same(counts,[l.population,r.population])&&same(d.columns,['left_column','right_column','left_rows','matched_rows']))
        for(const [i,j] of group){
          const found=d.rows.filter(row=>row[0]===String(i)&&row[1]===String(j))
          ensure(found.length===1&&found[0][2]===l.population&&count(found[0][3])&&BigInt(found[0][3])<=BigInt(l.population))
          e.proof.push([i,j,found[0][3]])
        }
        history.append(t('Full-domain check: ','אימות תחום מלא: ')+group.map(([i,j])=>`${name(lc[i].name)} ↔ ${name(rc[j].name)}`).join(' · '),d)
      }
      const result=await resolvePairs(e,candidates,h)
      let coverage=t(`Examined ${lc.length} of ${sourceColumns(left)} source columns with exact supported types in ${name(left.name)} and ${rc.length} of ${sourceColumns(right)} in ${name(right.name)}; ${l.population} and ${r.population} rows. Checked ${candidates.length} single-column candidate pairs.`,
        `נבדקו ${lc.length} מתוך ${sourceColumns(left)} עמודות ב־${name(left.name)} ו־${rc.length} מתוך ${sourceColumns(right)} ב־${name(right.name)}; ${l.population} ו־${r.population} שורות. אומתו ${candidates.length} זוגות מועמדים בעמודה אחת.`)
      const compound=result.status==='none'?await discoverComposite(e,tables,[lc,rc],h,history,t):undefined
      if(compound){
        coverage+=' '+(compound.limited?t(`Measured ${compound.tuples} two-column key counts; ${compound.candidates} possible correspondences exceed the ${maxCompositeChecks}-check complete verification budget.`,
          `נמדדו ${compound.tuples} מפתחות בני שתי עמודות; ${compound.candidates} התאמות אפשריות חורגות מתקציב האימות המלא.`):
          t(`Measured ${compound.tuples} two-column key counts and verified ${compound.candidates} possible correspondences.`,
          `נמדדו ${compound.tuples} מפתחות בני שתי עמודות ואומתו ${compound.candidates} התאמות אפשריות.`))
        if(compound.limited)return await publish(t('The complete two-column search would exceed the verification budget. No unique correspondence was established.',
          'החיפוש המלא של מפתחות בני שתי עמודות חורג מתקציב האימות. לא נקבעה התאמה יחידה.')+'\n\n'+coverage)
      }
      const selected=compound?.result??result
      if(selected.status!=='unique'||!selected.selected){
        const matching=compound?compound.result.matching.map(([i,j,p,q])=>`${name(lc[i].name)} + ${name(lc[j].name)} ↔ ${name(rc[p].name)} + ${name(rc[q].name)}`).join(' · '):
          result.matching.map(([i,j])=>`${name(lc[i].name)} ↔ ${name(rc[j].name)}`).join(' · ')
        return await publish((selected.status==='ambiguous'?t(`More than one complete exact key correspondence was found (${selected.matching.length}). A unique structural key cannot be inferred. A separate analysis needs an explicit intended key pairing. ${matching}`,
          `נמצאה יותר מהתאמת מפתחות מדויקת אחת (${selected.matching.length}). לא ניתן להסיק מפתח מבני יחיד. ניתוח נוסף מחייב לציין במפורש את זוג המפתחות. ${matching}`):t(
          'No unique complete one-to-one key correspondence was established among the supported one- and two-column exact key candidates.','לא נמצאה התאמת מפתחות חד-חד-ערכית מלאה ויחידה בין המפתחות הנתמכים בני עמודה אחת או שתיים.'))+'\n\n'+coverage)
      }
      const side=(table:DataTable,column:DataColumn,eligible:number,second?:DataColumn):RelationSide=>({table:table.id,name:table.name,key:column.name,type:column.type,eligible,columns:sourceColumns(table),
        ...(second?{second:{key:second.name,type:second.type}}:{})})
      const [i,j,p,q]=selected.selected
      proof={version:compound?2:1,left:side(left,lc[i],lc.length,compound?lc[j]:undefined),
        right:side(right,rc[compound?p!:j],rc.length,compound?rc[q!]:undefined),population:l.population,candidates:compound?compound.candidates:candidates.length,
        acquiredTurn:previous?.acquiredTurn??c.messages.at(-1)!.id}
      if(previous&&relationIdentity(previous)!==relationIdentity(proof))return {content:t('The previous key correspondence could not be authenticated against the current source. Discover the relationship again.',
        'לא ניתן היה לאמת את התאמת המפתחות הקודמת מול המקור הנוכחי. בקשו לגלות את הקשר שוב.')}
      if(request.kind==='discover')return await publish(t(
        `**${name(left.name)} · ${name(relationKeyLabel(proof.left))} ↔ ${name(right.name)} · ${name(relationKeyLabel(proof.right))}**\n\nThe two exact, nonblank key domains match one-to-one on every one of the ${proof.population} source rows. ${coverage} Matching values establish structural correspondence within these tables. Their business meaning must be confirmed before reconciliation. To use this correspondence, specify both amount and currency fields in the table order.`,
        `**${name(left.name)} · ${name(relationKeyLabel(proof.left))} ↔ ${name(right.name)} · ${name(relationKeyLabel(proof.right))}**\n\nתחומי המפתחות המדויקים והלא־ריקים תואמים חד-חד-ערכית בכל ${proof.population} שורות המקור. ${coverage} התאמת הערכים מעידה על קשר מבני בטבלאות. יש לאשר את משמעותם העסקית לפני ההתאמה. ציינו את עמודות הסכום והמטבע לפי סדר הטבלאות.`),proof,tables)
    }
      }
    // Explicit direction and currency semantics belong to the user's new
    // request, never to a guessed meaning of the discovered identifiers.
    if(request.kind!=='reconcile')return {content:help}
    let learnedFieldsFrom:string|undefined,usedEquivalentFields=false
    let revalidatedFieldEquivalences:FieldEquivalences|undefined,currentComparisons:FieldComparison[][]|undefined
    if(request.learned){
      const match=learnedFields(c,refs,tables,proof,!!request.useEquivalences)
      if(!match)return {content:roleHelp}
      request=match.request
      learnedFieldsFrom=match.fromTurn
      usedEquivalentFields=match.usedEquivalentFields
      if(match.groups.some(group=>group.length>1)){
        const [la,ra,lc,rc]=match.groups
        revalidatedFieldEquivalences={amounts:[la.map(v=>v.name),ra.map(v=>v.name)],currencies:[lc.map(v=>v.name),rc.map(v=>v.name)]}
        currentComparisons=[[la,lc],[ra,rc]].map(groups=>groups.flatMap(([field,...others],role)=>others.map(candidate=>({role,field,candidate}))))
        usedEquivalentFields=true
      }
    }
    const [left,right]=tables,amounts=request.amounts.map((n,i)=>resolve(tables[i].columns,n)),currencies=request.currencies.map((n,i)=>resolve(tables[i].columns,n))
    if(amounts.some((a,i)=>!a||!eligible(tables[i]).includes(a)||!exactNumericType.test(a.type)||relationKeys(i?proof.right:proof.left).includes(a.name))||
      currencies.some((a,i)=>!a||!textType.test(a.type)||a===amounts[i]))return {content:request.learned?roleHelp:reconcileHelp}
    const field=(a:DataColumn,alias?:string)=>`${alias?alias+'.':''}${quote(a.name)}`
    const amount=(a:DataColumn,alias?:string)=>`CAST(${field(a,alias)} AS HUGEINT)`
    const currency=request.currency
    const valid=(a:DataColumn,b:DataColumn,alias?:string)=>`${field(a,alias)} = ${amount(a,alias)} AND ${field(b,alias)} = '${currency}'`
    // Every retained operand is an independently observed complete source
    // total in the same authorized immutable version. Reuse does not replace
    // the new exact join, authored currency or all-row identity checks.
    const teaching=request.learnEquivalences&&retaining(c)?teachComparisons(tables,proof,amounts.map(v=>v!),currencies.map(v=>v!)):undefined
    const fieldEquivalences:FieldEquivalences|undefined=teaching?{amounts:[[amounts[0]!.name],[amounts[1]!.name]],currencies:[[currencies[0]!.name],[currencies[1]!.name]]}:undefined
    const allComparisons=currentComparisons??teaching??[[],[]]
    const reusedEqualities=new Map<string,ReusedEquality>(),confirmedTeaching=new Set<FieldComparison>(),newEqualities:EqualityWitness[]=[]
    const recordEquality=(side:number,field:string,candidate:string,witnesses:EqualityWitness[])=>{
      if(witnesses.length)reusedEqualities.set(equalityKey({side,field,candidate}),{side,field,candidate,witnesses})
    }
    const comparisons=allComparisons.map((pairs,side)=>pairs.filter(pair=>{
      const path=equalityPath(retainedEqualities,side,pair.field.name,pair.candidate.name)
      if(!path)return true
      recordEquality(side,pair.field.name,pair.candidate.name,path)
      if(teaching)confirmedTeaching.add(pair)
      return false
    }))
    const width=Math.max(...comparisons.map(v=>v.length))
    const labels=['side','population','valid_rows','total_minor',...Array.from({length:width},(_,i)=>'equivalent_'+i)]
    const operandKeys=tables.map((_,side)=>({side,amount:amounts[side]!.name,currencyField:currencies[side]!.name,currency}))
    // Equal per-row amount and currency vectors preserve the independently
    // measured validity count and integer sum. New comparisons need a scan.
    const remembered=operandKeys.map((key,i)=>{
      if(comparisons[i].length)return
      const exact=retainedTotals.find(v=>totalKey(v)===totalKey(key))
      if(exact)return exact
      for(const total of retainedTotals){
        if(total.side!==i||total.currency!==currency)continue
        const a=equalityPath(retainedEqualities,i,key.amount,total.amount),b=equalityPath(retainedEqualities,i,key.currencyField,total.currencyField)
        if(!a||!b)continue
        recordEquality(i,key.amount,total.amount,a);recordEquality(i,key.currencyField,total.currencyField,b)
        return total
      }
    })
    const missing=[0,1].filter(i=>!remembered[i])
    const direct=remembered.map(v=>v?.total)
    const currentTurn=c.messages.at(-1)!.id
    const currentTotals=remembered.slice()
    const sizes=[proof.population,proof.population]
    if(missing.length){
      const totalSQL=missing.map(i=>{
        const a=amounts[i]!,b=currencies[i]!,condition=valid(a,b)
        const values=[String(i),'count(*)',`count(*) FILTER (WHERE ${condition})`,`sum(${amount(a)}) FILTER (WHERE ${condition})`,
          ...Array.from({length:width},(_,j)=>{
            const pair=comparisons[i][j]
            return pair?`count(*) FILTER (WHERE ${quote(pair.field.name)} = ${quote(pair.candidate.name)})`:'NULL'
          })]
        return `SELECT ${values.map((v,j)=>v+' AS '+labels[j]).join(', ')} FROM ${tables[i].id}`
      }).join(' UNION ALL ')
      h.phase('Independently checking monetary source totals','אימות עצמאי של סכומי המקור')
      const measuredTables=missing.map(i=>tables[i]),totalsPlan=makePlan(measuredTables,totalSQL),totals=await h.query(totalsPlan)
      const measuredSizes=exact(totals,totalsPlan,measuredTables,labels.length,missing.length)
      ensure(same(measuredSizes,missing.map(()=>proof.population))&&same(totals.columns,labels))
      const measured=missing.map(i=>totals.rows.find(row=>row[0]===String(i)))
      ensure(measured.every(row=>row&&row[1]===proof.population&&count(row[2])&&BigInt(row[2])<=BigInt(proof.population)))
      for(const [position,i] of missing.entries()){
        const counts=measured[position]!.slice(4)
        ensure(counts.every((v,j)=>j<comparisons[i].length?count(v)&&BigInt(v)<=BigInt(proof.population):v===null))
        for(const [j,pair] of comparisons[i].entries()){
          if(currentComparisons&&counts[j]!==proof.population){
            await h.check()
            return {content:roleHelp}
          }
          if(counts[j]===proof.population){
            newEqualities.push({side:i,field:pair.field.name,candidate:pair.candidate.name,fromTurn:currentTurn})
            if(teaching)confirmedTeaching.add(pair)
          }
        }
      }
      if(measured.some(row=>row![2]!==proof.population))return {content:t(
        'Reconciliation withheld. Some source rows have missing or noninteger amounts or a currency different from the explicitly requested currency.',
        'ההתאמה לא פורסמה. בחלק משורות המקור חסרים סכומים או שהם אינם שלמים, או שהמטבע שונה מהמטבע שהוגדר.')}
      for(const [position,i] of missing.entries()){
        const total=measured[position]![3]
        ensure(total!==null&&signed.test(total))
        direct[i]=total
        currentTotals[i]={...operandKeys[i],total,fromTurn:currentTurn}
      }
      history.append(width?t('Independent source totals and full-row field equality','סכומי מקור עצמאיים ושוויון עמודות בכל השורות'):t('Independent source totals','סכומי מקור עצמאיים'),totals)
    }
    if(fieldEquivalences)for(const [i,pairs] of allComparisons.entries())for(const pair of pairs){
      if(confirmedTeaching.has(pair))(pair.role?fieldEquivalences.currencies:fieldEquivalences.amounts)[i].push(pair.candidate.name)
    }
    const reusedTotals=remembered.flatMap((v,i)=>v?[{side:v.side,total:v.total,fromTurn:v.fromTurn,
      ...(totalKey(v)!==totalKey(operandKeys[i])?{fromFields:{amount:v.amount,currencyField:v.currencyField}}:{})}]:[])
    const measuredOrReused=currentTotals.filter((v):v is SourceTotal=>!!v)
    const retainedNext=[...retainedTotals.filter(v=>!measuredOrReused.some(key=>totalKey(v)===totalKey(key))),...measuredOrReused].slice(-maxRetainedTotals)
    const retainedEqualitiesNext=[...retainedEqualities.filter(v=>!newEqualities.some(edge=>equalityKey(v)===equalityKey(edge))),...newEqualities].slice(-maxRetainedEqualities)
    const transform=proof.transform
    const projectedAmounts=transform?amounts.map(v=>({...v!,name:'measure_value'})):amounts
    const projectedCurrencies=transform?currencies.map(v=>({...v!,name:'currency_value'})):currencies
    const a=amount(projectedAmounts[0]!,'l'),b=amount(projectedAmounts[1]!,'r'),rk=transform?'r.match_key':`r.${quote(proof.right.key)}`
    const joinCondition=transform?'l.match_key = r.match_key':relationKeys(proof.left).map((key,i)=>`l.${quote(key)} = r.${quote(relationKeys(proof.right)[i])}`).join(' AND ')
    const input=tables.map((table,i)=>{
      if(!transform)return table.id+(i?' r':' l')
      const key=table.columns.find(c=>c.name===(i?proof.right.key:proof.left.key));ensure(key)
      return transformedSource(table,key,i,transform,[`${quote(amounts[i]!.name)} AS measure_value`,`${quote(currencies[i]!.name)} AS currency_value`])
    })
    const integral=`${valid(projectedAmounts[0]!,projectedCurrencies[0]!,'l')} AND ${valid(projectedAmounts[1]!,projectedCurrencies[1]!,'r')}`
    const joinSQL=`SELECT count(*) AS joined_rows, count(${rk}) AS matched_rows, count(*) FILTER (WHERE ${integral}) AS valid_rows, sum(${a}) AS left_total_minor, sum(${b}) AS right_total_minor, sum(${a} - ${b}) AS difference_minor, count(*) FILTER (WHERE ${a} = ${b}) AS equal_rows, count(*) FILTER (WHERE ${a} <> ${b}) AS different_rows, sum(abs(${a} - ${b})) AS absolute_difference_minor, sum(CASE WHEN ${a} > ${b} THEN ${a} - ${b} ELSE 0 END) AS first_excess_minor, sum(CASE WHEN ${b} > ${a} THEN ${b} - ${a} ELSE 0 END) AS second_excess_minor FROM ${input[0]} LEFT JOIN ${input[1]} ON ${joinCondition}`
    h.phase('Checking the exact matched reconciliation','אימות ההתאמה המדויקת לפי המפתחות')
    const joinPlan=makePlan(tables,joinSQL),joined=await h.query(joinPlan),populations=exact(joined,joinPlan,tables,11,1)
    ensure(same(joined.columns,['joined_rows','matched_rows','valid_rows','left_total_minor','right_total_minor','difference_minor',
      'equal_rows','different_rows','absolute_difference_minor','first_excess_minor','second_excess_minor']))
    const [rows,matched,verified,lTotal,rTotal,difference,equal,unequal,absolute,firstExcess,secondExcess]=joined.rows[0]
    ensure(same(populations,sizes)&&rows===proof.population&&matched===rows&&verified===rows&&lTotal===direct[0]&&rTotal===direct[1]&&
      [lTotal,rTotal,difference,absolute,firstExcess,secondExcess].every(n=>n!==null&&signed.test(n))&&count(equal)&&count(unequal)&&BigInt(equal)+BigInt(unequal)===BigInt(rows!)&&
      BigInt(lTotal!)-BigInt(rTotal!)===BigInt(difference!)&&BigInt(firstExcess!)>=0n&&BigInt(secondExcess!)>=0n&&
      BigInt(firstExcess!)-BigInt(secondExcess!)===BigInt(difference!)&&BigInt(firstExcess!)+BigInt(secondExcess!)===BigInt(absolute!)&&
      (unequal==='0')===(absolute==='0'))
    history.append(t('All matched pairs and financial identity','כל הזוגות שהותאמו והזהות הכספית'),joined)
    const reconciled:RelationProof={...proof,reconciliation:{currency:request.currency,leftAmount:amounts[0]!.name,rightAmount:amounts[1]!.name,
      leftCurrency:currencies[0]!.name,rightCurrency:currencies[1]!.name,...(reusedTotals.length?{reusedTotals}:{}),...(learnedFieldsFrom?{learnedFieldsFrom}:{}),
      ...(fieldEquivalences?{fieldEquivalences}:{}),...(usedEquivalentFields?{usedEquivalentFields:true}:{}),
      ...(revalidatedFieldEquivalences?{revalidatedFieldEquivalences}:{}),...(reusedEqualities.size?{reusedFieldEqualities:[...reusedEqualities.values()]}:{})}}
    const equivalenceLabels=fieldEquivalences?[...fieldEquivalences.amounts,...fieldEquivalences.currencies]
      .filter(group=>group.length>1).map(group=>group.map(name).join(' = ')).join(' · '):''
    let teachingMessage=''
    const revalidatedLabels=revalidatedFieldEquivalences?[...revalidatedFieldEquivalences.amounts,...revalidatedFieldEquivalences.currencies]
      .filter(group=>group.length>1).map(group=>group.map(name).join(' = ')).join(' · '):''
    if(request.learnEquivalences){
      if(equivalenceLabels)teachingMessage=t(
        `\n\nAdditional field names with exact equality on every source row: ${equivalenceLabels}. These names have been retained under your instruction for this conversation. To authorize applying them to new tables, ask: Reconcile using the learned equivalent fields and the discovered key.`,
        `\n\nשמות עמודות נוספים שנמצאו שווים בדיוק בכל שורות המקור: ${equivalenceLabels}. השמות נשמרו בהנחייתכם בשיחה זו. כדי לאשר שימוש בהם בטבלאות חדשות, בקשו: התאם לפי העמודות השקולות שנלמדו ולפי המפתח שנלמד.`)
      else if(fieldEquivalences)teachingMessage=t('\n\nNo additional exact field equivalents were established.','\n\nלא נמצאו עמודות נוספות שקולות בדיוק.')
      else teachingMessage=t('\n\nEquivalent field names were not retained under the current learning policy or verification limits.',
        '\n\nשמות עמודות שקולים לא נשמרו בהתאם למדיניות הלמידה הנוכחית או מגבלות האימות.')
    }
    const answer=await publish(t(`Reconciled every one of the ${rows} matched keys in ${request.currency} minor units.\n\n${name(left.name)} · ${name(amounts[0]!.name)}: **${lTotal}**\n\n${name(right.name)} · ${name(amounts[1]!.name)}: **${rTotal}**\n\nDifference (first minus second): **${difference}**. Total absolute difference: **${absolute}**. First-table excess: **${firstExcess}**. Second-table excess: **${secondExcess}**. Equal amounts: **${equal}**. Different amounts: **${unequal}**.\n\nBoth source totals were independently checked${reusedTotals.length?' (including '+reusedTotals.length+' previously verified '+(reusedTotals.length===1?'total':'totals')+' reused after checking access and source versions)':''}; the authored currency and exact integer amounts were verified on every matched row.`,
      `הותאמו כל ${rows} המפתחות ביחידות משנה של ${request.currency}.\n\n${name(left.name)} · ${name(amounts[0]!.name)}: **${lTotal}**\n\n${name(right.name)} · ${name(amounts[1]!.name)}: **${rTotal}**\n\nהפרש (ראשונה פחות שנייה): **${difference}**. סכום ההפרשים המוחלטים: **${absolute}**. יתרה בטבלה הראשונה: **${firstExcess}**. יתרה בטבלה השנייה: **${secondExcess}**. סכומים שווים: **${equal}**. סכומים שונים: **${unequal}**.\n\nסכומי שני המקורות נבדקו באופן עצמאי${reusedTotals.length?' (כולל '+reusedTotals.length+' סכומים שאומתו בעבר לאחר בדיקת הרשאות וגרסאות המקורות)':''}; המטבע והסכומים השלמים המדויקים אומתו בכל זוג שורות.`)+
      (learnedFieldsFrom?t('\n\nThe financial fields were selected from your previously verified reconciliation instructions in this conversation. Current values and access were checked afresh.','\n\nהעמודות הכספיות נבחרו מהוראות ההתאמה שאומתו בעבר בשיחה זו. הערכים והגישה הנוכחיים נבדקו מחדש.'):'' )+
      (usedEquivalentFields?t('\n\nYour instruction authorized names previously observed equal on every row. Their equivalence was established in the earlier source tables.',
        '\n\nהנחייתכם אישרה שמות שנמצאו שווים בעבר בכל שורה. השקילות ביניהם נקבעה בטבלאות המקור הקודמות.'):'' )+
      (revalidatedLabels?t(`\n\nCo-present authorized alternatives were checked on every current source row and are equal: ${revalidatedLabels}. The first name in each verified group was used for the reconciliation.`,
        `\n\nעמודות חלופיות מורשות שנמצאו יחד נבדקו בכל שורה במקור הנוכחי והן שוות: ${revalidatedLabels}. השם הראשון בכל קבוצה שאומתה שימש להתאמה.`):'')+
      (reusedEqualities.size?t('\n\nRetained complete field-equality evidence in this same verified source version was reused. Equal amount and currency vectors can share independently measured source totals.',
        '\n\nנעשה שימוש חוזר בראיות שוויון עמודות מלאות שנשמרו באותה גרסת מקור מאומתת. וקטורים שווים של סכומים ומטבע יכולים להשתמש באותם סכומי מקור שנמדדו באופן עצמאי.'):'')+teachingMessage,reconciled,tables,retainedNext,retainedEqualitiesNext)
    if(answer.data)teachFields(c,refs,request,reconciled)
    return answer
  }catch(e){
    h.signal.throwIfAborted()
    const code=e instanceof Error?e.message:String(e)
    if(!/^data_(?:numeric|types|sql|sql_function|sql_complex|record_limit|limit|currency|duplicate_join)$/u.test(code))throw e
    await h.check()
    return {content:t('The complete relationship or financial reconciliation could not be verified with the exact supported source types, currency and precision. No calculation was published.',
      'לא ניתן היה לאמת את הקשר המלא או ההתאמה הכספית בסוגי המקור, המטבע והדיוק הנתמכים. לא פורסם חישוב.')}
  }
}
