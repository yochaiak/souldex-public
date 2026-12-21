import type {Conversation,Locale,Message} from './kinds'
import {editBoundary} from './editMemory'
import type {DataCatalog,DataPlan,DataReceipt,DatasetRef,DataTable} from './dataTypes'

type PeriodGrain='fiscal-year'|'fiscal-quarter'|'month'|'day'
type Unit={kind:'currency',code:string,scale:'major'|'minor'|'thousands'|'millions',field:string}|{kind:'quantity',label:string}
type MetricDefinition={
  name:string,table:string,amount:string,unit:Unit,period:{field:string,grain:PeriodGrain},
  recordKey:string,groups:string[],join?:{table:string,left:string,right:string}
}
type MetricRun={name:string,period:string,groups:string[],filters:{field:string,value:string}[]}
type MetricRequest=
  {kind:'define',definition:MetricDefinition}|{kind:'run',request:MetricRun}|
  {kind:'fields',table?:string}|
  {kind:'invalid',command:'define'|'run',name?:string}
export type FinanceMetricReceipt={
  kind:'definition'|'result',owner:string,turn:string,definition:string,records:string
}

const prefixes={define:/^(?:define metric|הגדר(?:י|ו)? מדד)(?=\s|$)/iu,
  run:/^(?:run metric|הר(?:ץ|יצי|יצו) מדד|חשב(?:י|ו)? מדד)(?=\s|$)/iu}
const relation=/^t(?:0|[1-9]\d{0,5})(?:_(?:0|[1-9]\d{0,5}))?$/
const metricFields=/^(?:metric fields|עמודות למדד)(?:\s+(t(?:0|[1-9]\d{0,5})(?:_(?:0|[1-9]\d{0,5}))?))?[.!?]?$/iu
const exactNumber=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d{1,2},\d{1,2}\))$/
const integer=/^U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)$/
const scalarType=(kind:string)=>kind==='VARCHAR'||exactNumber.test(kind)||kind==='DATE'
const literal=(value:string,max=256)=>!!value&&value.length<=max&&!/[\p{C}]/u.test(value)
const lines:Record<string,string>={
  table:'table','טבלה':'table',sum:'sum','סכום':'sum',unit:'unit','יחידה':'unit',
  'currency field':'currency','עמודת מטבע':'currency','period field':'periodField','עמודת תקופה':'periodField',
  'period grain':'periodGrain','רזולוציית תקופה':'periodGrain','record key':'key','מפתח רשומה':'key',
  'group fields':'groupFields','עמודות קיבוץ':'groupFields',join:'join','צירוף':'join',
  period:'period','תקופה':'period','group by':'groupBy','קיבוץ לפי':'groupBy',
  where:'where','סינון':'where'
}
const grains:Record<string,PeriodGrain>={
  'fiscal-year':'fiscal-year','שנת כספים':'fiscal-year','fiscal-quarter':'fiscal-quarter','רבעון כספי':'fiscal-quarter',
  month:'month','חודש':'month',day:'day','יום':'day'
}

export function isFinanceMetricRequest(text:string){
  const q=text.trim()
  return metricFields.test(q)||prefixes.define.test(q)||prefixes.run.test(q)
}

function fields(value:string|undefined){
  if(!value)return []
  const result=value.split(',').map(x=>x.trim())
  if(result.length>4||new Set(result).size!==result.length||result.some(x=>!literal(x)))throw Error('fields')
  return result
}

// Only the user's explicit, bounded form is executable. The model and
// the table contents never supply financial semantics or query operators.
export function financeMetricRequest(text:string):MetricRequest|undefined{
  const q=text.trim(),schema=metricFields.exec(q)
  if(schema)return {kind:'fields',...(schema[1]?{table:schema[1].toLowerCase()}:{})}
  const command=prefixes.define.test(q)?'define':prefixes.run.test(q)?'run':undefined
  if(!command)return
  const [header,...entries]=q.split(/\r?\n/u)
  const named=/^(?:"([^"]+)"|“([^”]+)”|״([^״]+)״)$/u.exec(header.replace(prefixes[command],'').trim())
  const name=named?.[1]??named?.[2]??named?.[3]
  const invalid={kind:'invalid',command,name} as const
  if(!name||!literal(name,100)||q.length>4096||entries.length>20)return invalid
  const required=command==='define'?['table','sum','unit','periodField','periodGrain','key']:['period']
  const allowed=new Set([...required,...(command==='define'?['currency','groupFields','join']:['groupBy','where'])])
  const values=new Map<string,string>(),filters:MetricRun['filters']=[]
  try{
    for(const entry of entries){
      if(!entry.trim())continue
      const match=/^([^:]+):\s*(.+)$/u.exec(entry.trim())
      if(!match)return invalid
      const key=lines[match[1].trim().toLowerCase()],value=match[2].trim()
      if(!allowed.has(key)||!literal(value,1024)||values.has(key))return invalid
      if(key==='where'){
        const filter=/^(.+?)\s+=\s+(.+)$/u.exec(value)
        if(!filter||!literal(filter[1].trim())||!literal(filter[2].trim())||filters.length>=4)return invalid
        filters.push({field:filter[1].trim(),value:filter[2].trim()})
      }else values.set(key,value)
    }
    if(required.some(key=>!values.has(key)))return invalid
    if(command==='run'){
      const period=values.get('period')!
      if(!literal(period))return invalid
      return {kind:'run',request:{name,period,groups:fields(values.get('groupBy')),filters}}
    }
    const table=values.get('table')!,amount=values.get('sum')!,recordKey=values.get('key')!
    const periodField=values.get('periodField')!,rawGrain=values.get('periodGrain')!
    const grain=Object.hasOwn(grains,rawGrain)?grains[rawGrain]:undefined
    const rawUnit=values.get('unit')!,currency=values.get('currency')
    const money=/^(?:currency|מטבע)\s+([A-Z]{3})(?:\s+(major|minor|thousands|millions))?$/u.exec(rawUnit)
    const quantity=/^(?:quantity|כמות)\s+(.+)$/u.exec(rawUnit)
    if(!relation.test(table)||!literal(amount)||!literal(recordKey)||!literal(periodField)||!grain)return invalid
    let unit:Unit
    if(money&&currency&&literal(currency)){
      unit={kind:'currency',code:money[1],scale:(money[2]??'major') as 'major'|'minor'|'thousands'|'millions',field:currency}
    }else if(quantity&&literal(quantity[1],60)&&!currency)unit={kind:'quantity',label:quantity[1]}
    else return invalid
    let join:MetricDefinition['join']
    const rawJoin=values.get('join')
    if(rawJoin){
      const [rightTable,left,right,...extra]=rawJoin.split('|').map(x=>x.trim())
      if(extra.length||!relation.test(rightTable)||rightTable===table||!left||!right||!literal(left)||!literal(right))return invalid
      join={table:rightTable,left,right}
    }
    return {kind:'define',definition:{name,table,amount,unit,period:{field:periodField,grain},
      recordKey,groups:fields(values.get('groupFields')),...(join?{join}:{})}}
  }catch{return invalid}
}

const t=(locale:Locale,en:string,he:string)=>locale==='he'?he:en
const escape=(text:string)=>text.replace(/[\\\x60*_#~|<>\[\]()!]/gu,'\\$&')
const definitionText=(d:MetricDefinition)=>JSON.stringify(d)

export function financeMetricTemplate(locale:Locale,command:'define'|'run'){
  if(command==='run')return t(locale,
    'Run metric "Actual spend"\nPeriod: 2025\nGroup by: Department',
    'הרץ מדד ״הוצאה בפועל״\nתקופה: 2025\nקיבוץ לפי: מחלקה')
  return t(locale,
    'Define metric "Actual spend"\nTable: t0\nSum: Amount\nUnit: currency ILS\nCurrency field: Currency\nPeriod field: FiscalYear\nPeriod grain: fiscal-year\nRecord key: EntryId\nGroup fields: Department',
    'הגדר מדד ״הוצאה בפועל״\nטבלה: t0\nסכום: סכום\nיחידה: מטבע ILS\nעמודת מטבע: מטבע\nעמודת תקופה: שנת כספים\nרזולוציית תקופה: שנת כספים\nמפתח רשומה: מזהה\nעמודות קיבוץ: מחלקה')
}

export function financeMetricGuide(locale:Locale,command:'define'|'run'){
  if(command==='run')return t(locale,
    'After defining a metric, use its exact name in the same conversation with unchanged source versions. Enter the exact period stored in the data. Grouping is optional. For an allowed grouping field you can add an equality filter, such as “Where: Department = Finance”.',
    'לאחר הגדרת מדד השתמשו בשמו המדויק באותה שיחה ובגרסאות המקור שלא השתנו. ציינו את התקופה בדיוק כפי שהיא נשמרה בנתונים. הקיבוץ אופציונלי. לעמודת קיבוץ שאושרה אפשר להוסיף סינון שוויון, למשל ״סינון: מחלקה = כספים״.')
  return t(locale,
    'Define a metric on attached versioned local tables in an original conversation. Ask “Metric fields” to see table IDs and column names, or “Metric fields t0” to inspect one table. Replace the sample fields and unit with your actual values. The amount field must be an integer or fixed decimal and the record key must be unique and non-null. For a quantity use “Unit: quantity hours” and omit the currency field. An optional dimension join uses “Join: t1 | DepartmentId | Id” with a unique key in t1. Use “Group fields: t1.Department” to allow that dimension field.',
    'צרפו טבלאות מקומיות בעלות גרסה בשיחה מקורית. שאלו ״עמודות למדד״ כדי לראות את מזהי הטבלאות ושמות העמודות, או ״עמודות למדד t0״ כדי לבדוק טבלה אחת. החליפו את העמודות והיחידה בדוגמה בערכים שלכם. עמודת הסכום צריכה להיות מספר שלם או עשרוני מדויק, ומפתח הרשומה חייב להיות ייחודי ושאינו NULL. למדד כמותי השתמשו ב״יחידה: כמות שעות״ והשמיטו את עמודת המטבע. לצירוף אופציונלי לטבלת ממד השתמשו ב״צירוף: t1 | מזהה מחלקה | מזהה״ עם מפתח ייחודי ב־t1. כדי לאפשר את עמודת הממד השתמשו ב״עמודות קיבוץ: t1.מחלקה״.')
}

function metricHelp(locale:Locale,command:'define'|'run'){
  return financeMetricGuide(locale,command)+'\n\n\x60\x60\x60\n'+financeMetricTemplate(locale,command)+'\n\x60\x60\x60'
}

// Schema labels are inert code spans. Limit the display independently of
// the inspector's preview so a wide or large catalog cannot fill the chat.
function schemaLabel(value:string){
  const fence='\x60'.repeat(1+Math.max(0,...(value.match(/\x60+/gu)??[]).map(s=>s.length)))
  return fence+' '+value+' '+fence
}

function catalogFieldsReply(catalog:DataCatalog,locale:Locale,target?:string){
  const text=(en:string,he:string)=>t(locale,en,he)
  const tables=catalog.tables.filter(table=>table.kind==='table'&&relation.test(table.id)&&(!target||table.id===target))
  const blocks:string[]=[]
  let remaining=8000,partial=!!catalog.partial||catalog.skipped>0
  for(const table of tables.slice(0,target?1:18)){
    const name=literal(table.name)?' · '+schemaLabel(table.name):''
    const head='**'+table.id+'**'+name,fields:string[]=[]
    if(remaining<head.length+100){partial=true;break}
    remaining-=head.length+100
    const total=table.columnCount??table.columns.length
    for(const column of table.columns.slice(0,target?128:24)){
      if(!literal(column.name)||!literal(column.type,80)){partial=true;continue}
      const row='- '+schemaLabel(column.name)+' · '+schemaLabel(column.type)+
        (column.name==='__row'&&table.generatedRow?text(' · Generated row locator',' · מזהה שורה שנוצר אוטומטית'):'')
      if(row.length+1>remaining){partial=true;break}
      remaining-=row.length+1
      fields.push(row)
    }
    if(fields.length!==total)partial=true
    blocks.push([head,text('Fields shown','עמודות מוצגות')+' · '+fields.length+' / '+total,...fields].join('\n'))
  }
  if(blocks.length!==tables.length)partial=true
  const heading=text('Local metric fields','עמודות למדד מקומי')
  const result=blocks.length?[heading,text('Structured tables shown','טבלאות מובנות מוצגות')+' · '+blocks.length,...blocks]:
    [heading,text('No matching structured table is present in the inspected catalog.','לא נמצאה טבלה מובנית תואמת בקטלוג שנבדק.')]
  if(partial)result.push(text('The catalog or field display is incomplete. To narrow the list, ask “Metric fields t0” with the table ID you need.',
    'הקטלוג או תצוגת העמודות חלקיים. לצמצום הרשימה שאלו ״עמודות למדד t0״ עם מזהה הטבלה הרצוי.'))
  return result.join('\n\n')
}

type Binding={name:string,type:string,table:string}
type BoundDefinition={
  definition:MetricDefinition,amount:Binding,recordKey:Binding,period:Binding,unit?:Binding,
  groups:Binding[],table:DataTable,join?:{table:DataTable,left:Binding,right:Binding}
}
type MetricProblem='schema'|'grain'|'scope'|'run'|'coverage'|'empty'
class MetricError extends Error{
  constructor(readonly problem:MetricProblem){super('finance_metric_'+problem)}
}
const requireMetric=(condition:unknown,problem:MetricProblem)=>{
  if(!condition)throw new MetricError(problem)
}
function tableBinding(catalog:DataCatalog,id:string){
  const matches=catalog.tables.filter(x=>x.id===id)
  if(matches.length!==1||matches[0].kind!=='table'||matches[0].columnCount!==undefined&&
    matches[0].columnCount!==matches[0].columns.length)throw new MetricError('schema')
  return matches[0]
}

export function bindFinanceMetric(definition:MetricDefinition,catalog:DataCatalog):BoundDefinition{
  requireMetric(catalog.skipped===0,'schema')
  const table=tableBinding(catalog,definition.table)
  const dimension=definition.join?tableBinding(catalog,definition.join.table):undefined
  const relations=dimension?[table,dimension]:[table]
  function field(raw:string,owner?:DataTable):Binding{
    // Match the same qualified fields the worker understands. Preserve
    // exact catalog spelling and reject duplicate native candidates.
    const candidates=relations.filter(tab=>!owner||tab.id===owner.id).flatMap(tab=>tab.columns.flatMap(c=>
      raw===c.name||raw===tab.id+'.'+c.name?[{name:tab.id+'.'+c.name,type:c.type,table:tab.id}]:[]))
    if(candidates.length!==1||candidates[0].name.endsWith('.__row'))throw new MetricError('schema')
    const chosen=candidates[0]
    const folded=chosen.name.toLowerCase()
    const ambiguous=relations.flatMap(tab=>tab.columns.filter(c=>
      c.name.toLowerCase()===folded||(tab.id+'.'+c.name).toLowerCase()===folded))
    requireMetric(ambiguous.length===1,'schema')
    return chosen
  }
  const amount=field(definition.amount,table),recordKey=field(definition.recordKey,table)
  const period=field(definition.period.field,table)
  const unit=definition.unit.kind==='currency'?field(definition.unit.field,table):undefined
  requireMetric(exactNumber.test(amount.type)&&
    (recordKey.type==='VARCHAR'||exactNumber.test(recordKey.type))&&scalarType(period.type)&&
    (!unit||unit.type==='VARCHAR')&&new Set([amount.name,recordKey.name,period.name,...(unit?[unit.name]:[])]).size===(unit?4:3),'schema')
  const groups=definition.groups.map(g=>field(g))
  requireMetric(groups.every(f=>scalarType(f.type)&&![amount.name,recordKey.name,period.name,unit?.name].includes(f.name))&&
    new Set(groups.map(g=>g.name)).size===groups.length,'schema')
  let join:BoundDefinition['join']
  if(dimension&&definition.join){
    const left=field(definition.join.left,table),right=field(definition.join.right,dimension)
    requireMetric((left.type==='VARCHAR'||exactNumber.test(left.type))&&left.type===right.type,'schema')
    join={table:dimension,left,right}
  }
  return {definition,amount,recordKey,period,unit,groups,table,join}
}

const metric=(op:string,column:string)=>({op,column,other:''})
function basePlan(b:BoundDefinition):DataPlan{
  return {kind:'query',table:b.table.id,join:b.join?.table.id??'',left:b.join?.left.name??'',right:b.join?.right.name??'',
    filters:[],group:[],metrics:[],sort:'',descending:false,limit:100,terms:'',format:'none',explain:false}
}
export function grainPlan(b:BoundDefinition):DataPlan{
  const plan=basePlan(b),key=b.recordKey.name
  plan.metrics=[metric('count','*'),metric('count',key),metric('missing',key),metric('distinct',key)]
  return plan
}

function valueFor(value:string,kind:string){
  if(integer.test(kind))return /^[+-]?\d{1,38}$/u.test(value)
  if(exactNumber.test(kind))return /^[+-]?\d{1,38}(?:\.\d{1,38})?$/u.test(value)
  if(kind==='DATE'){
    if(!/^\d{4}-\d{2}-\d{2}$/u.test(value))return false
    const date=new Date(value+'T00:00:00Z')
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value
  }
  return kind==='VARCHAR'&&literal(value)
}
export function metricPlan(b:BoundDefinition,request:MetricRun):DataPlan{
  requireMetric(request.name===b.definition.name&&valueFor(request.period,b.period.type),'run')
  function approved(raw:string){
    const matches=b.groups.filter(g=>g.name===raw||g.name.slice(g.table.length+1)===raw)
    if(matches.length!==1)throw new MetricError('run')
    return matches[0]
  }
  const group=request.groups.map(g=>approved(g).name)
  const filters=request.filters.map(f=>{
    const column=approved(f.field)
    requireMetric(valueFor(f.value,column.type),'run')
    return {column:column.name,op:'=',value:f.value}
  })
  requireMetric(new Set(group).size===group.length&&new Set(filters.map(f=>f.column)).size===filters.length,'run')
  const plan=basePlan(b)
  plan.filters=[{column:b.period.name,op:'=',value:request.period}]
  if(b.unit&&b.definition.unit.kind==='currency')plan.filters.push({column:b.unit.name,op:'=',value:b.definition.unit.code})
  plan.filters.push(...filters)
  plan.group=group
  plan.metrics=[metric('sum',b.amount.name),metric('count','*'),metric('count',b.amount.name),metric('missing',b.amount.name)]
  return plan
}

const exactCount=(value:unknown):value is string=>typeof value==='string'&&/^(?:0|[1-9]\d{0,38})$/u.test(value)
function complete(d:DataReceipt,b:BoundDefinition){
  const names=[b.table.name,...(b.join?[b.join.table.name]:[])]
  requireMetric(d.complete&&!d.limited&&!d.approximate&&d.sources.length===names.length&&
    d.sources.every((name,i)=>name===names[i])&&!d.warnings.some(w=>/^Unmatched left rows:/u.test(w)),'coverage')
}
export function verifyMetricGrain(d:DataReceipt,b:BoundDefinition){
  complete(d,b)
  const key=b.recordKey.name,columns=['count','count('+key+')','missing('+key+')','distinct('+key+')']
  const row=d.rows[0]
  requireMetric(d.columns.join('\0')===columns.join('\0')&&d.rows.length===1&&exactCount(d.total)&&d.total===d.matched&&
    row?.[0]===d.total&&row[1]===d.total&&row[2]==='0'&&row[3]===d.total,'grain')
  requireMetric(d.total!=='0','empty')
  return d.total
}

export function verifyMetricResult(d:DataReceipt,b:BoundDefinition,plan:DataPlan,records:string){
  complete(d,b)
  const name=b.amount.name,columns=[...plan.group,'sum('+name+')','count','count('+name+')','missing('+name+')']
  requireMetric(d.total===records&&d.columns.join('\0')===columns.join('\0')&&exactCount(d.matched),'coverage')
  const groups=new Set<string>()
  let covered=0n
  for(const row of d.rows){
    const keys=row.slice(0,plan.group.length),[amount,count,present,missing]=row.slice(plan.group.length)
    requireMetric(keys.every(k=>k!==null&&!k.endsWith('…'))&&!groups.has(JSON.stringify(keys))&&
      exactCount(count)&&present===count&&missing==='0'&&
      (count==='0'?amount===null:typeof amount==='string'&&/^-?\d+(?:\.\d+)?$/u.test(amount)),'coverage')
    groups.add(JSON.stringify(keys))
    covered+=BigInt(count!)
  }
  requireMetric(covered===BigInt(d.matched)&&
    (plan.group.length?d.rows.every(row=>row[plan.group.length+1]!=='0'):d.rows.length===1),'coverage')
}

function sameScope(message:Message,refs:DatasetRef[]){
  return message.datasets?.length===refs.length&&message.datasets.every((r,i)=>
    r.id===refs[i].id&&r.version===refs[i].version&&!r.live)
}

// Keep definitions in the private conversation journal. Reconstruct only
// an explicitly authored, successfully verified definition after restart.
function previousDefinition(c:Conversation,name:string,refs:DatasetRef[]){
  if(c.origin)return
  const boundary=editBoundary(c)
  for(let i=c.messages.length-2;i>=boundary;i--){
    const message=c.messages[i]
    if(message.role!=='user')continue
    if(!sameScope(message,refs))break
    const request=financeMetricRequest(message.content),answer=c.messages[i+1]
    if(!request||request.kind==='run'||request.kind==='fields'||request.kind==='invalid'&&(request.command!=='define'||request.name!==name))continue
    if(request.kind==='invalid')return
    if(request.definition.name!==name)continue
    const receipt=answer?.data,marker=receipt?.financeMetric
    if(answer?.role!=='assistant'||answer.state!=='done'||!receipt?.complete||receipt.limited||receipt.approximate||
      receipt.version!==refs.map(r=>r.version).join(':')||!receipt.verification?.operations||
      marker?.kind!=='definition'||marker.owner!==c.id||marker.turn!==message.id||
      marker.definition!==definitionText(request.definition)||!exactCount(marker.records)||marker.records==='0'||
      receipt.total!==marker.records||receipt.matched!==marker.records)return
    return {definition:request.definition,turn:message.id,records:marker.records}
  }
}

const unitText=(locale:Locale,unit:Unit)=>{
  if(unit.kind==='quantity')return unit.label
  const scales={major:['',''],minor:['minor units of ','יחידות משנה של '],thousands:['thousands of ','אלפי '],millions:['millions of ','מיליוני ']}
  return scales[unit.scale][locale==='he'?1:0]+unit.code
}
const grainText=(locale:Locale,grain:PeriodGrain)=>{
  const names:Record<PeriodGrain,[string,string]>={'fiscal-year':['fiscal year','שנת כספים'],
    'fiscal-quarter':['fiscal quarter','רבעון כספי'],month:['month','חודש'],day:['day','יום']}
  return names[grain][locale==='he'?1:0]
}
type MetricHooks={
  signal:AbortSignal,phase:(en:string,he:string)=>void,check:()=>Promise<void>,
  inspect:(hint:{text:string,relations:string[]})=>Promise<DataCatalog>,query:(plan:DataPlan)=>Promise<DataReceipt>,
  verify:(d:DataReceipt)=>void
}

export async function financeMetricTurn(c:Conversation,refs:DatasetRef[],locale:Locale,request:MetricRequest,h:MetricHooks):
  Promise<{content:string,data?:DataReceipt,schemaInspected?:boolean}>{
  const text=(en:string,he:string)=>t(locale,en,he)
  if(request.kind==='invalid')return {content:metricHelp(locale,request.command)}
  if(c.origin||refs.some(r=>r.live))return {content:text('Use metric commands in an original conversation with versioned local sources.',
    'השתמשו בפקודות מדד בשיחה המקורית עם מקורות מקומיים בעלי גרסה.')}
  try{
    if(request.kind==='fields'){
      await h.check()
      h.phase('Checking table fields','בדיקת עמודות הטבלאות')
      const catalog=await h.inspect({text:request.table?'table '+request.table:'',relations:request.table?[request.table]:[]})
      if(catalog.version!==refs.map(r=>r.version).join(':'))throw Error('data_changed')
      const content=catalogFieldsReply(catalog,locale,request.table)
      await h.check()
      h.signal.throwIfAborted()
      return {content,schemaInspected:true}
    }
    const saved=request.kind==='run'?previousDefinition(c,request.request.name,refs):undefined
    if(request.kind==='run'&&!saved)throw new MetricError('scope')
    const definition=request.kind==='define'?request.definition:saved!.definition
    const owner=c.id,turn=request.kind==='define'?c.messages.at(-1)!.id:saved!.turn
    requireMetric(!!turn,'scope')
    await h.check()
    h.phase('Validating metric fields','אימות עמודות המדד')
    const catalog=await h.inspect({text:definitionText(definition).slice(0,1800),
      relations:[definition.table,...(definition.join?[definition.join.table]:[])]})
    if(catalog.version!==refs.map(r=>r.version).join(':'))throw Error('data_changed')
    const bound=bindFinanceMetric(definition,catalog)
    const plan=request.kind==='run'?metricPlan(bound,request.request):undefined
    h.phase('Checking unique record keys and joins','בדיקת ייחודיות מפתחות וצירופים')
    const grain=await h.query(grainPlan(bound)),records=verifyMetricGrain(grain,bound)
    if(saved&&records!==saved.records)throw Error('data_changed')
    const name=escape(definition.name),unit=escape(unitText(locale,definition.unit))
    let data=grain,content:string
    if(!plan&&request.kind==='define'){
      const runPrefix=text('Run metric','הרץ מדד')
      content=text('Metric defined in this conversation','המדד הוגדר בשיחה זו')+' · **'+name+'**\n\n'+
        text('Sum of','סכום העמודה')+' · '+escape(bound.amount.name)+'\n\n'+
        text('Declared unit','יחידה שהוגדרה')+' · '+unit+'\n\n'+
        text('Stored period field','עמודת תקופה שמורה')+' · '+escape(bound.period.name)+' ('+grainText(locale,definition.period.grain)+')\n\n'+
        text('Verified unique, non-null record keys','אומתו מפתחות רשומה ייחודיים שאינם ריקים')+' · '+records+'\n\n'+
        (bound.join?text('Verified dimension join','צירוף לטבלת ממד שאומת')+' · '+escape(bound.join.left.name)+' = '+escape(bound.join.right.name)+'\n\n':'')+
        text('The definition is bound to the current source versions. You can execute it using an exact stored period.',
          'ההגדרה קשורה לגרסאות הנוכחיות של המקורות. ניתן להפעיל אותה לתקופה השמורה במקור.')+'\n\n'+
        runPrefix+' "'+name+'"\n\n'+text('Period: your stored period value','תקופה: ערך התקופה כפי שנשמר במקור')+
        (definition.groups.length?'\n\n'+text('Allowed grouping or equality filters','עמודות מותרות לקיבוץ או סינון שוויון')+' · '+definition.groups.map(escape).join(', '):'')
    }else if(plan&&request.kind==='run'){
      h.phase('Calculating the defined metric','חישוב המדד שהוגדר')
      data=await h.query(plan)
      verifyMetricResult(data,bound,plan,records)
      const heading='**'+name+'** · '+text('Declared unit','יחידה שהוגדרה')+' '+unit
      const period=text('Stored period','תקופה שמורה')+' ('+grainText(locale,definition.period.grain)+') · '+escape(request.request.period)
      const count=text('Matching records','רשומות תואמות')+' · '+data.matched+' / '+records
      const result=data.matched==='0'?text('No records matched the defined period and filters. No sum is available.',
        'לא נמצאו רשומות לתקופה ולמסננים שהוגדרו. אין סכום להצגה.'):
        plan.group.length?text('Verified amounts by the requested groups are shown in the results table.',
          'הסכומים שאומתו לפי קבוצות הבקשה מוצגים בטבלת התוצאות.'):
          '**'+data.rows[0][0]+'** '+unit
      content=[heading,period,result,count,text('Unique record keys, join coverage and populated amounts were checked.',
        'נבדקו ייחודיות מפתחות הרשומה, כיסוי הצירוף וערכים מלאים בעמודת הסכום.')].join('\n\n')
    }else throw new MetricError('run')
    await h.check()
    h.signal.throwIfAborted()
    h.verify(data)
    data.financeMetric={kind:request.kind==='define'?'definition':'result',owner,turn,definition:definitionText(definition),records}
    return {content,data}
  }catch(e){
    h.signal.throwIfAborted()
    if(!(e instanceof MetricError))throw e
    const messages:Record<MetricProblem,[string,string]>={
      schema:['Check the table IDs, exact column names and types. The amount must be an integer or fixed decimal, a currency field must be text, and the selected schema must be complete.',
        'בדקו את מזהי הטבלאות, שמות העמודות המדויקים והסוגים שלהן. הסכום חייב להיות מספר שלם או עשרוני מדויק, עמודת המטבע צריכה להיות טקסט וסכמת הטבלאות צריכה להיות מלאה.'],
      grain:['The record key is missing or repeated. Specify one unique, non-null key for every row.',
        'מפתח הרשומה חסר או כפול. ציינו מפתח יחיד, ייחודי ושאינו ריק לכל שורה.'],
      scope:['No verified definition with this name is available in the current conversation and source versions. Define the metric again.',
        'אין הגדרה מאומתת בשם זה בשיחה ובגרסאות המקורות הנוכחיות. הגדירו את המדד מחדש.'],
      run:['Specify a valid stored period and only the allowed grouping and equality-filter fields.',
        'ציינו תקופה תקינה כפי שנשמרה במקור, והשתמשו רק בעמודות שאושרו לקיבוץ ולסינון שוויון.'],
      coverage:['The metric could not be verified completely. Check unmatched join keys, missing amounts, incomplete coverage and the number of groups. No metric value was published.',
        'לא ניתן היה לאמת את המדד במלואו. בדקו מפתחות צירוף ללא התאמה, סכומים חסרים, כיסוי חלקי ומספר קבוצות. לא פורסם ערך למדד.'],
      empty:['The source table has no records from which to verify the definition.','בטבלת המקור אין רשומות לאימות ההגדרה.']
    }
    return {content:text(...messages[e.problem])}
  }
}
