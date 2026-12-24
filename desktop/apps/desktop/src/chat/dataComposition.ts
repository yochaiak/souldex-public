import type {Conversation,Locale,Message} from './kinds'
import type {DataCatalog,DataReceipt,DatasetRef,OperandProof} from './dataTypes'
import {exactAnswer,exactPlan,mean,type ExactPlan} from './dataExact'
import {investigationPlan} from './dataInvestigation'
import {completedComparison} from './soulPolicy'
import {integer} from './dataExactScope'
import {traceReply} from './analysisTrace'

type Kind='sum'|'present'|'number'
type Witness={kind:Exclude<Kind,'number'>,field:string,type:string,value:string,population:string,sql:string}
type Saved={index:number,turn:string,question:string,witness:Witness}
type Acquisition={scope:string,operands:Saved[]}
const acquired=new WeakMap<DatasetRef[],Acquisition>()
const whole=/^(?:0|[1-9]\d{0,38})$/
const decimal=/^-?\d{1,39}(?:\.\d{1,38})?$/
const opaque=/^[a-f0-9]{32}$/
// A saved conversation can be much larger than the native operand ledger.
// Bound the search without changing the lifetime or authority of that ledger.
const historyPairs=32

function sameGrant(a:DatasetRef,b:DatasetRef|undefined){
  return !!b&&a.id===b.id&&a.version===b.version&&b.files===1&&!b.live&&!b.skipped
}

function scope(c:Conversation){
  const q=c.messages.at(-1),ref=c.datasets?.[0],boundary=c.editBoundary??0
  if(!q?.id||q.role!=='user'||q.undo||q.inputVersion!==c.selected||q.inputWriting!==c.writingId||
    c.origin||typeof c.model!=='string'||c.policy!=='auto'&&c.policy!=='soul'||
    c.cutoff!==undefined&&c.editBoundary===undefined||!Number.isSafeInteger(boundary)||
    boundary<0||boundary>=c.messages.length||c.datasets?.length!==1||!ref?.id||!ref.version||
    ref.version.includes(':')||q.datasets?.length!==1||!sameGrant(ref,q.datasets[0])||
    ref.files!==1||ref.skipped||ref.live)return
  // An explicitly empty model is the deterministic app's model-free scope.
  // It remains distinct from both an installed model and an unspecified scope.
  return JSON.stringify([c.id,c.model,c.policy,c.cutoff,c.editBoundary,c.selected,c.writingId,ref.id,ref.version])
}

// Bind a complete, explicit scalar question to one full relation. Do not
// reuse implicit scope, a filtered/grouped population, or a rounded type.
function scalar(question:string,catalog:DataCatalog,locale:Locale,plan?:ExactPlan){
  const table=catalog.tables[0]
  if(catalog.total!==1||catalog.tables.length!==1||catalog.skipped||catalog.partial!==false||
    table?.kind!=='table'||table.id!=='t0'||table.columns.length!==table.columnCount)return
  function single(exact:ExactPlan|undefined){
    const group=exact?.groups[0],metric=group?.checks[0]
    if(exact?.request===question&&!exact.multi&&!exact.profile&&exact.groups.length===1&&
      exact.decisions.length===1&&group&&!group.scope&&!group.audit&&!group.duplicates&&!group.scenario&&
      group.checks.length===1&&metric?.field&&['sum','present','number'].includes(metric.kind))return metric
  }
  if(plan&&!single(plan))return
  const parsed=exactPlan(question,catalog,locale),metric=single(parsed)
  if(!parsed||!metric?.field||plan&&plan.decisions[0].sql!==parsed.decisions[0].sql)return
  const column=table.columns.find(c=>c.name===metric.field)
  if(!column||!integer.test(column.type))return
  return {parsed,kind:metric.kind as Kind,field:metric.field,type:column.type,title:metric.title}
}

export function operandRequest(c:Conversation,catalog:DataCatalog,locale:Locale,plan:ExactPlan){
  const key=scope(c),q=c.messages.at(-1)
  if(!key||!q||!opaque.test(q.id))return
  const s=scalar(q.content,catalog,locale,plan)
  if(s&&(s.kind==='sum'||s.kind==='present'))return {operandTurn:q.id,operandScope:key}
}

function operand(q:Message,d:DataReceipt,catalog:DataCatalog,locale:Locale,plan?:ExactPlan):Witness|undefined{
  const s=scalar(q.content,catalog,locale,plan),inv=d.investigation,step=inv?.steps[0],v=d.verification
  if(!s||s.kind==='number'||d.version!==catalog.version||!d.complete||d.cached!==false||d.limited||d.approximate||
    d.fallback||d.recovery||d.decision||d.pendingReport||d.pendingReview||d.citations.length||
    !inv?.compiled||inv.exactRequest!==q.content||inv.stop||inv.offset||inv.remaining||inv.steps.length!==1||
    !step||step.cached!==false||step.preview||step.program||step.terms||step.limited||step.approximate||
    d.plan.kind!=='investigate'||d.plan.format!=='none'||d.plan.table!=='t0'||d.plan.sql!==s.parsed.decisions[0].sql||
    d.plan.program||d.plan.terms||d.plan.tables?.length!==1||d.plan.tables[0]!=='t0'||
    d.plan.join||d.plan.filters.length||d.plan.group.length||d.plan.metrics.length||
    !v||v.operations!==1||v.sourceTables!==1||v.review||v.composition||!step.sql||step.sql!==d.sql||
    d.matched!=='1'||d.total!=='1'||step.total!=='1'||step.counts.length!==1||step.counts[0].id!=='t0'||
    !whole.test(step.counts[0].rows)||JSON.stringify(step.counts)!==JSON.stringify(d.counts)||
    JSON.stringify(step.rows)!==JSON.stringify(d.rows)||JSON.stringify(step.columns)!==JSON.stringify(d.columns)||
    step.sources.length!==1||step.sources[0]!==catalog.tables[0].name||d.sources.length!==1||d.sources[0]!==step.sources[0])return
  try{exactAnswer(s.parsed,d,locale)}catch{return}
  const value=step.rows[0][0],population=step.counts[0].rows
  // Null populations use the normal query, including all-null sums.
  if(value===null||!whole.test(population)||population==='0'||
    (s.kind==='sum'?!decimal.test(value):!whole.test(value)||value==='0'||BigInt(value)>BigInt(population)))return
  return {kind:s.kind,field:s.field,type:s.type,value,population,sql:step.sql}
}

// Acquire only the bounded verified projection after a fresh native pass.
// No raw data or new persistent memory is retained beyond the normal
// conversation receipt. The current renderer and branch must have issued it.
export function rememberOperand(c:Conversation,d:DataReceipt,catalog:DataCatalog,locale:Locale,plan?:ExactPlan){
  const key=scope(c),refs=c.datasets
  if(!key||!refs||!plan)return
  const index=c.messages.length-1,q=c.messages[index],witness=operand(q,d,catalog,locale,plan)
  if(!witness){acquired.delete(refs);return}
  const prior=acquired.get(refs)
  const operands=prior?.scope===key&&prior.operands.at(-1)?.index===index-2?prior.operands.slice(-1):[]
  acquired.set(refs,{scope:key,operands:[...operands,{index,turn:q.id,question:q.content,witness}]})
}

type Projection=Pick<DataReceipt,'version'|'plan'|'sql'|'columns'|'rows'|'matched'|'total'|'complete'|
  'cached'|'limited'|'approximate'|'citations'|'parameters'|'counts'|'sources'>
type Attested={proof:OperandProof,receipt:Projection}
function attested(q:Message,d:DataReceipt):Attested|undefined{
  const proof=d.operandProof
  if(proof?.version!==1||proof.turn!==q.id||!opaque.test(proof.token))return
  const {version,plan,sql,columns,rows,matched,total,complete,cached,limited,approximate,citations,parameters,counts,sources}=d
  return {proof,receipt:{version,plan,sql,columns,rows,matched,total,complete,cached,limited,approximate,citations,parameters,counts,sources}}
}

function derivedMean(c:Conversation,q:Message,a:Message,catalog:DataCatalog,locale:Locale){
  const d=a.data,proof=d?.verification?.composition
  if(proof?.version!==1||proof.kind!=='mean'||!d?.complete||d.approximate||d.limited||
    d.sql!==''||d.verification?.operations!==0||!completedComparison(c,q,a))return false
  const parsed=scalar(q.content,catalog,locale)
  return parsed?.kind==='number'&&parsed.field===proof.field
}

export function previousComposition(c:Conversation,catalog:DataCatalog,locale:Locale,plan:ExactPlan){
  const key=scope(c),saved=c.datasets&&acquired.get(c.datasets)
  const index=c.messages.length-1,q=c.messages[index]
  if(!key||catalog.version!==c.datasets![0].version||index-4<(c.editBoundary??0))return
  const original=saved?.scope===key&&saved.operands.length===2&&
    saved.operands[0].index===index-4&&saved.operands[1].index===index-2?saved.operands:undefined
  const target=scalar(q.content,catalog,locale,plan)
  if(!target||target.kind!=='number')return
  const found=new Map<Witness['kind'],{at:number,turn:string,witness:Witness,proof:Attested|undefined}>()
  const seen=new Set([q.id]),ref=c.datasets![0]
  const boundary=Math.max(c.editBoundary??0,index-2*historyPairs)
  for(let at=index-2;at>=boundary&&found.size<2;at-=2){
    const entry=original?.find(item=>item.index===at),source=c.messages[at],answer=c.messages[at+1]
    if(source?.role!=='user'||answer?.role!=='assistant'||answer.state!=='done'||
      !source.id||!answer.id||source.id===answer.id||seen.has(source.id)||seen.has(answer.id)||
      source.undo||answer.undo||answer.taskStatusOf||answer.writing||answer.version||
      source.inputVersion!==c.selected||source.inputWriting!==c.writingId||
      source.datasets?.length!==1||!sameGrant(ref,source.datasets[0])||
      entry&&(source.id!==entry.turn||source.content!==entry.question))break
    seen.add(source.id);seen.add(answer.id)
    // Explanation turns and already-derived full-table means carry no new
    // operand. They leave an earlier verified calculation available.
    if(!entry&&(traceReply(c.id,source,answer)||derivedMean(c,source,answer,catalog,locale)))continue
    if(!answer.data||!completedComparison(c,source,answer,true))break
    const proof=attested(source,answer.data)
    if(!entry&&!proof)break
    const witness=operand(source,answer.data,catalog,locale)
    if(!witness||entry&&JSON.stringify(witness)!==JSON.stringify(entry.witness))break
    if(witness.field!==target.field||witness.type!==target.type||found.has(witness.kind))continue
    found.set(witness.kind,{at,turn:source.id,witness,proof})
  }
  const sum=found.get('sum'),count=found.get('present')
  if(!sum||!count||sum.witness.population!==count.witness.population)return
  const inMemory=!!original&&Math.min(sum.at,count.at)===index-4&&Math.max(sum.at,count.at)===index-2
  const proofs=[sum,count].sort((a,b)=>a.at-b.at).map(item=>item.proof)
  const attestation=proofs.every(proof=>proof!==undefined)?{operandScope:key,operands:proofs}:undefined
  if(!inMemory&&!attestation)return
  const population=sum.witness.population
  const value=mean(sum.witness.value,count.witness.value,BigInt(population))
  if(value===null)return
  // This is a derived calculation receipt. Keep both original operation
  // bindings in the proof and leave the fresh-query fields empty.
  const data:DataReceipt={
    version:catalog.version,plan:{...investigationPlan('none'),table:'t0',explain:false},
    columns:[target.title],rows:[[value]],matched:'1',total:'1',cached:true,complete:true,
    peakBytes:0,elapsedMs:0,limited:false,warnings:[],citations:[],sql:'',parameters:[],
    counts:[{id:'t0',rows:population}],sources:[catalog.tables[0].name],approximate:false,
    verification:{operations:0,identities:1,sourceTables:1,composition:{
      version:1,kind:'mean',field:target.field,population,
      sum:{turn:sum.turn,sql:sum.witness.sql,value:sum.witness.value},
      count:{turn:count.turn,sql:count.witness.sql,value:count.witness.value}
    }}
  }
  return {data,...(!inMemory?{attestation}:{})}
}
