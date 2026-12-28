// A complete match is required. A partial parse could drop a filter, choose
// the wrong population, or apply a previous scope to an unrelated question.
import type {DataCatalog,DataColumn,DataReceipt,DataStep,DataTable} from './dataTypes'
import type {Decision} from './dataInvestigation'
import {stepOffset} from './dataTypes'
import {duplicateCheck,duplicateAnswer,duplicateList,type DuplicateKeys} from './dataDuplicates'
import {scenario,scenarioSql,scenarioAnswer,type Scenario} from './dataScenario'
import {orderedChecks} from './dataChecklist'
import {shownNumber} from './dataDigits'
import type {Locale} from './kinds'
import {integer,normalize,num,operators,population,portions,quote,refineWhere,resolve,scalar,splitWords,type Population} from './dataExactScope'

type Metric={title:string,expr:string,kind:'coverage'|'count'|'number'|'distinct'|'present'|'missing'|'min'|'max'|'sum',field?:string}
type Group={checks:Metric[],source?:{id:string,name:string},duplicates?:DuplicateKeys,scenario?:Scenario,audit?:string,scope?:Population}
export type ExactPlan={profile?:boolean,multi?:boolean,documentSources?:number,omitted?:{id:string,name:string}[],decisions:Decision[],groups:Group[],table:string,request?:string,packing:number}
const numeric=/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const withoutPunctuation=(q:string)=>normalize(q).replace(/[.?!]+$/,'').trim()

// Closed natural-language forms for an explicitly authored sum. The
// measure and every population field still bind to the current catalog.
// An ordinary singular unit ("byte") may identify its plural column
// ("Bytes") only when there is no competing exact or plural field.
function aggregateMeasure(raw:string,columns:DataColumn[]){
  let field=resolve(columns,raw)
  if(/^[a-z]+$/iu.test(raw)&&!/s$/iu.test(raw)){
    const candidates=columns.filter(c=>[normalize(raw),normalize(raw+'s')].includes(normalize(c.name)))
    if(candidates.length!==1)return
    field=resolve(columns,candidates[0].name)
  }
  return field&&integer.test(field.type)?field:undefined
}
function rowSubject(raw:string,table:DataTable){
  if(/^(?:rows|records)$/iu.test(raw))return true
  // A domain noun must be the exact basename of this table and have an
  // independently bound singular identifier field. Otherwise it could
  // imply a narrower population than the one we can verify.
  const noun=normalize(raw),name=table.name.split(/[\\/]/u).at(-1)?.replace(/\.(?:csv|tsv|parquet|arrow|feather)$/iu,'')
  return /^[a-z]+s$/u.test(noun)&&!!name&&normalize(name)===noun&&!!resolve(table.columns,noun.slice(0,-1))
}
function authoredPortions(question:string,table?:DataTable){
  if(!table)return portions(question)
  const q=question.trim()
  if(!q||q.length>2400)return
  const ending=/[.?!]\s*(return just the calculated value|show only the grouped totals)[.?!]?$/iu.exec(q)
  const display=ending&&normalize(ending[1])
  const sentence=(ending?q.slice(0,ending.index):q).replace(/[.?!]+$/u,'').trim()
  const columns=table.columns
  const filtered=/^how many (.+?) belong to ("(?:[^"]|"")*"|“[^”]*”|'(?:[^']|'')*'|[\p{L}\p{N}_-]+) (.+?) ([\p{L}\p{N}_-]+) collectively$/iu.exec(sentence)
  if(filtered){
    const measure=aggregateMeasure(filtered[1],columns),field=resolve(columns,filtered[3])
    if(!measure||!field||!rowSubject(filtered[4],table)||display&&display!=='return just the calculated value')return
    return {measure:'Sum '+quote(measure.name),by:'',where:quote(field.name)+' = '+filtered[2]}
  }
  const grouped=/^for each (.+?),\s*what combined (.+?) total do its ([\p{L}\p{N}_-]+) (?:use|contain|report|have)$/iu.exec(sentence)
  const total=/^for each (.+?),\s*what is (?:the )?total(?: of)? (.+?)$/iu.exec(sentence)
  const group=grouped??total
  if(group){
    const field=resolve(columns,group[1]),measure=aggregateMeasure(group[2],columns)
    if(!field||!measure||grouped&&!rowSubject(grouped[3],table)||display&&display!=='show only the grouped totals')return
    return {measure:'Sum '+quote(measure.name),by:quote(field.name),where:''}
  }
  return portions(question)
}
function scope(text:string,columns:DataColumn[]){
  const tokens=normalize(text)
  const match=tokens.match(/^(?:investigate|check|analy[sz]e|audit) (?:the )?(.+?) (?:column|field)(?= |[.:]|$)/u)
  const target=match&&resolve(columns,match[1])
  if(match&&!target)return
  const rest=tokens.slice(match?.[0].length??0)
  // Only accept instructions concerning presentation/order. Any restriction
  // on dates, regions, populations, units, etc. goes to the full planner.
  const audit=/\b(?:gaps?|consecutive|missing integers?)\b|פערים|רציפות/iu.test(rest)
  if(audit&&(!target||!integer.test(target.type)))return
  const unknown=rest.replace(/\b\d{1,6}(?=\s+(?:(?:separate|read-only) )*(?:queries|checks|operations|steps)\b)/gu,' ')
    .replace(/\b(?:with|as|and|a|in order|perform|keep|run|these|please|calculate|compute|give|me|use|make|the|all|report|results?|each|check[s]?|every|for|queries|query|receipts?|read-only|separate(?:ly)?|independently|operations?|following|do|steps?|one|two|three|four|five|six|seven|eight|nine|ten|then|no python|no combined queries|any evidence of gaps?|gaps?)\b/giu,' ')
    .replace(/(?:בנפרד|לפי הסדר|חשב|בצע|בדיקות|שאילתות)/gu,' ').replace(/[.:,;\s]/gu,'')
  if(unknown)return
  return {target,audit}
}

function metric(item:string,columns:DataColumn[],target:DataColumn|undefined,he:boolean):Metric|undefined{
  const text=withoutPunctuation(item)
    .replace(/^(?:please )?(?:get|find|give me|calculate|compute|show|return|what is|what's|check|חשב|מצא|הצג|מהו|מהי|מה) /u,'')
    .replace(/^(?:the |את )/u,'').replace(/^exact /u,'')
    .replace(/^ה(?=סכום|ממוצע|מינימום|מקסימום)/u,'').replace(/^(סכום|ממוצע|מינימום|מקסימום) של /u,'$1 ')
  if(/^(?:(?:count|number of|how many) (?:the )?(?:all )?(?:rows|records)|row count|count\(\*\)|(?:מספר|כמות|ספור) (?:כל )?(?:השורות|שורות|הרשומות|רשומות))$/u.test(text))
    return {expr:'count(*)',title:he?'מספר שורות':'Row count',kind:'count'}
  const filter=text.match(/^(?:count|number of|how many|מספר|ספור) (?:the )?(?:records|rows|שורות|רשומות) (?:where |with |שבהן )?(.+?)\s*(>=|<=|<>|>|<|=|(?<=\s)(?:exceeds|greater than|more than|above|over|less than|below|under|at least|at most|equals|equal to|is|מעל|מתחת|לפחות|שווה)(?=\s))\s*(-?\d+(?:\.\d+)?)$/u)
  if(filter){
    const col=resolve(columns,filter[1])
    const op=operators.get(filter[2])??filter[2],bound=filter[3]
    if(!col||!integer.test(col.type)||!num.test(bound)||bound.replace(/[.-]/g,'').length>37)return
    return {expr:'count(*) FILTER (WHERE '+quote(col.name)+' '+op+' '+bound+')',
      title:(he?'שורות עם ':'Rows with ')+col.name+' '+op+' '+bound,kind:'count',field:col.name}
  }
  const m=text.match(/^(sum|total|minimum|min|smallest|lowest|maximum|max|largest|highest|mean|average|avg|count distinct|distinct count|count non-null|count null|מספר ערכים שונים|מספר ערכים חסרים|מספר ערכים קיימים|סכום|מינימום|מקסימום|ממוצע)(?: (?:of )?(?:the )?(.+))?$/u)
  if(!m)return
  const col=m[2]?resolve(columns,m[2]):target
  if(!col)return
  const field=col.name,k=quote(field)
  const kind=/^(min|smallest|lowest|מינימום)/u.test(m[1])?'min':/^(max|largest|highest|מקסימום)/u.test(m[1])?'max':
    /^(?:sum|total|סכום)$/u.test(m[1])?'sum':m[1].includes('distinct')||m[1]==='מספר ערכים שונים'?'distinct':
    m[1]==='count non-null'||m[1]==='מספר ערכים קיימים'?'present':
    m[1]==='count null'||m[1]==='מספר ערכים חסרים'?'missing':'number'
  if(['distinct','present','missing'].includes(kind)?!scalar(col):!integer.test(col.type))return
  const title=(he?{min:'מינימום',max:'מקסימום',sum:'סכום',distinct:'ערכים שונים',present:'ערכים קיימים',missing:'ערכים חסרים',number:'ממוצע'}:
    {min:'Minimum',max:'Maximum',sum:'Sum',distinct:'Distinct values',present:'Non-null values',missing:'Null values',number:'Average'})[kind]
  const expr=kind==='distinct'?'count(DISTINCT '+k+')':kind==='present'?'count('+k+')':
    kind==='missing'?'count(*) - count('+k+')':(kind==='number'?'sum':kind)+'('+k+')'
  return {title:title+' · '+field,expr,kind,field}
}

function auditColumns(name:string){
  const k=quote(name)
  return ['count(*)','count('+k+')','count(DISTINCT '+k+')','min('+k+')','max('+k+')',
    'count(*) FILTER (WHERE '+k+' <> trunc('+k+'))']
}

// Resolve a coordinated list as a single scan. Only allow an omitted
// field when the last item explicitly names the one shared column.
// Never discard a qualifier or propagate an ambiguous scope.
function coordinated(question:string,columns:DataColumn[],he:boolean){
  const body=withoutPunctuation(question)
    .replace(/^(?:(?:please )?(?:what are|calculate|compute|give me|show me|return)|מהם|מה|חשבו?|הצג|הציגו) /u,'')
    .replace(/^(?:the |את )/u,'')
  if(!body||body.length>1500)return
  const parts=splitWords(body,/\s*,\s*(?:and )?|\s+and\s+|\s+ו(?=ה?(?:סכום|ממוצע|מינימום|מקסימום)(?: |$))/gu)
    .map(p=>p.replace(/^ו?(?=ה?(?:סכום|ממוצע|מינימום|מקסימום)(?: |$))/u,'')
      .replace(/^ה(?=סכום|ממוצע|מינימום|מקסימום)/u,'').replace(/^(סכום|ממוצע|מינימום|מקסימום) של /u,'$1 '))
  if(parts.length<2||parts.length>64||parts.some(p=>!p))return
  const explicit=parts.map(p=>metric(p,columns,undefined,he))
  // A trailing predicate may apply to the entire request. Resolving its
  // field is insufficient to establish the population for each aggregate.
  if(explicit.some(v=>v?.kind==='count'&&v.field))return
  if(explicit.every((v):v is Metric=>!!v))return explicit
  const last=explicit.at(-1)
  if(!last?.field||explicit.slice(0,-1).some(Boolean))return
  const common=columns.find(c=>c.name===last.field)
  if(!common)return
  const shared=parts.map(p=>metric(p,columns,common,he))
  if(shared.every((v):v is Metric=>!!v&&v.field===common.name&&
    ['min','max','sum','number'].includes(v.kind)))return shared
}

// Scope is a projection of the user's own request, never a raw SQL fragment
// from a receipt. Always bind the saved text to the live catalog again.
type Context={prior?:DataReceipt,previous?:string,resume?:DataReceipt}
export function exactPlan(question:string,catalog:DataCatalog,locale:Locale,context:Context={}):ExactPlan|undefined{
  const {prior,previous,resume}=context
  if(resume?.investigation){
    const part=resume.investigation
    const plan=compile(part.exactRequest??question,catalog,locale,part.packing??16)
    const last=stepOffset(resume)+part.steps.length-1
    if(plan&&plan.decisions[last]?.sql===resume.plan.sql)return plan
    return
  }
  const saved=prior?.investigation
  if(!prior||!saved?.compiled||!saved.exactRequest)return compile(question,catalog,locale)
  const old=authoredPortions(saved.exactRequest,catalog.total===1?catalog.tables[0]:undefined),continuation=/^(?:and |what about |how about |ומה לגבי |ומה עם |ו(?=ה|לפי |כאשר ))/iu
  const q=question.trim().replace(continuation,'')
  const fragment=/^(?:by|group by|where|לפי|כאשר) /iu.test(q)
  const listAgain=/^(?:which ones|which keys|show (?:me )?(?:the duplicates|them)|list them|אילו מפתחות|איזה מהם|הצג את הכפילויות|הצג אותן)[.?!]?$/iu.test(q)
  if(!old||(!listAgain&&!old.by&&!old.where&&!continuation.test(question.trim())&&!fragment))return compile(question,catalog,locale)
  // A stale, incomplete, or ambiguous previous population cannot silently
  // turn into an unrestricted query. Give the full planner the context.
  if(!previous||prior.approximate||prior.fallback||prior.version!==catalog.version||
    !prior.verification||prior.verification.review?.rejected||!saved.steps.length||stepOffset(prior))return
  const parsed=compile(saved.exactRequest,catalog,locale)
  if(!parsed||parsed.decisions.length!==saved.steps.length||parsed.decisions.at(-1)?.sql!==prior.plan.sql)return
  if(parsed.multi){
    if(acrossTables(question))return compile(question,catalog,locale)
    // Scope refinement is allowed after all compatible tables finished,
    // including a receipt that names the unavailable tables. Rebind every
    // filter against each original table and require one consistent edit.
    if(saved.stop||prior.limited&&!parsed.omitted?.length||
      !prior.complete&&(!prior.limited||!parsed.omitted?.length)||!fragment)return compile(question,catalog,locale)
    if(!/^(?:where|כאשר) /iu.test(q))return
    try{exactAnswer(parsed,prior,locale)}catch{return}
    const next=portions(old.measure+' '+q)
    if(!next||!next.where)return
    let where=next.where
    if(old.where){
      const changes=new Set(catalog.tables.flatMap(table=>{
        const refined=refineWhere(old.where,next.where,table.columns,/^(?:and |ו(?=כאשר ))/iu.test(question.trim()))
        return refined===undefined?[]:[refined]
      }))
      if(changes.size!==1)return
      where=[...changes][0]
    }
    return compile(old.measure+' where '+where,catalog,locale)
  }
  const lastKeys=parsed.groups[0]?.duplicates
  // Only a verified, preview-limited key list can retain incomplete scope.
  // Require an explicit filter fragment, then recalculate the new population.
  const refineList=!prior.complete&&fragment&&lastKeys?.list&&prior.limited&&!saved.stop
  if(!prior.complete&&!refineList)return
  if(parsed.profile||lastKeys){
    // Rebuild all batches against the same grant before reusing a filter.
    // The next calculation always runs against the current source.
    try{exactAnswer(parsed,prior,locale)}catch{return}
  }else if(saved.steps.length!==1)return
  if(listAgain){
    if(!lastKeys||lastKeys.list)return
    const fields=lastKeys.names.map(quote).join(', ')
    return compile('List duplicate keys in '+fields+(old.where?' where '+old.where:''),catalog,locale)
  }
  const next=portions(fragment?old.measure+' '+q:q)
  if(!next||orderedChecks(q,true))return
  let measure=next.measure
  if(/^(?:the )?(?:average|mean|max(?:imum)?|min(?:imum)?|sum|total|ה?ממוצע|ה?מקסימום|ה?מינימום|ה?סכום)$/iu.test(measure)){
    const names=new Set(parsed.groups[0].checks.map(m=>m.kind!=='count'?m.field:undefined))
    const name=names.values().next().value
    if(names.size!==1||!name)return
    measure+=' '+quote(name)
  }
  if((old.by||old.where)&&/\ball (?:rows|records)\b|כל (?:השורות|הרשומות)/iu.test(measure))return
  const by=next.by||old.by
  const where=next.where&&old.where&&(fragment||continuation.test(question.trim()))?
    refineWhere(old.where,next.where,catalog.tables[0].columns,/^(?:and |ו(?=כאשר ))/iu.test(question.trim())):next.where||old.where
  if(where===undefined)return
  return compile(measure+(by?' by '+by:'')+(where?' where '+where:''),catalog,locale)
}

// A missing-value profile needs both a populated count and an
// independently filtered null count per field. Never split a pair or
// silently skip a column. Only a reader may identify a generated locator.
function profileRequest(measure:string){
  const text=withoutPunctuation(measure)
  return /^(?:(?:which|what) (?:columns|fields) (?:have|contain) (?:any )?(?:missing values|nulls|null values)|how many (?:missing values|nulls|null values) does each (?:column|field) have|באילו (?:עמודות|שדות) יש ערכים חסרים)$/u.test(text)||
    /^(?:(?:please )?(?:show(?: me)?|give me|count|check|report|find|list|calculate) (?:the )?(?:number of )?|how many )?(?:missing values|nulls|null values)(?: are there| are missing)? (?:per|in each|for each|in every|for every|in all|across all) (?:column|field)s?$/u.test(text)||
    /^(?:check|inspect|scan) (?:each|every|all) (?:column|field)s? for (?:missing values|nulls|null values)$/u.test(text)||
    /^(?:(?:כמה|ספור|הצג|הציגו|חשב|מצאו) (?:לי )?(?:את )?(?:מספר )?(?:ה)?ערכים (?:ה)?חסרים(?: יש)?|כמה ערכי null(?: יש)?) (?:בכל (?:עמודה|שדה|העמודות|השדות)|לכל (?:עמודה|שדה))$/u.test(text)
}
const widthOf=(m:Metric)=>m.kind==='number'||m.kind==='coverage'?2:1

// Compute one exact aggregate for every distinct visible table. Keep
// workbook tabs as separate relations and preserve any authored filter.
export function acrossTables(question:string){
  const parts=portions(question)
  if(!parts||parts.by)return
  const m=/^(.*?) (?:in|for|across|from) (?:each|every|all) (?:structured )?tables?$/iu.exec(parts.measure)??
    /^(.*?) (?:per (?:structured )?table|for each worksheet|in each worksheet)$/iu.exec(parts.measure)??
    /^(.*?) (?:בכל (?:ה?טבלאות|טבלה|גיליון)|לכל (?:טבלה|גיליון))$/u.exec(parts.measure)
  if(!m?.[1])return
  return m[1]+(parts.where?' where '+parts.where:'')
}

function compileAcross(question:string,catalog:DataCatalog,locale:Locale,packing:number):ExactPlan|undefined{
  const request=acrossTables(question)
  if(!request||catalog.skipped||catalog.partial||catalog.tables.length!==catalog.total||!catalog.tables.length||
    catalog.tables.length>128||new Set(catalog.tables.map(t=>t.id)).size!==catalog.tables.length||
    catalog.tables.some(t=>!['table','document'].includes(t.kind)||!/^t\d+(?:_\d+)?$/.test(t.id)))return
  // The complete catalog includes documents as separate source records.
  // An each-table calculation addresses only the structured relations.
  const tables=catalog.tables.filter(t=>t.kind==='table')
  if(!tables.length)return
  const documentSources=catalog.tables.length-tables.length
  const groups:Group[]=[],decisions:Decision[]=[],omitted:{id:string,name:string}[]=[]
  for(const table of tables){
    const source={id:table.id,name:table.name}
    const plan=compile(request,{...catalog,tables:[table],partition:undefined,total:1},locale,packing)
    const group=plan?.groups[0]
    if(!plan||plan.groups.length!==1||!group?.checks.length||group.scenario||group.audit||group.duplicates||
      group.scope?.by.length||group.checks.some(c=>c.kind==='coverage')){
      omitted.push(source)
      continue
    }
    groups.push({...group,source})
    decisions.push({...plan.decisions[0],title:table.name+' · '+plan.decisions[0].title,action:'explore'})
  }
  if(!decisions.length)return
  decisions.at(-1)!.action='finish'
  return {table:'',multi:true,...(documentSources?{documentSources}:{}),omitted,decisions,groups,request:question,packing}
}

function compile(question:string,catalog:DataCatalog,locale:Locale,packing=64):ExactPlan|undefined{
  if(acrossTables(question))return compileAcross(question,catalog,locale,packing)
  const table=catalog.tables[0],he=locale==='he'
  if(catalog.total!==1||catalog.tables.length!==1||!table||table.kind!=='table'||catalog.skipped||catalog.partial||
    table.columnCount!==undefined&&table.columnCount!==table.columns.length||!/^t\d+(?:_\d+)?$/.test(table.id)||
    packing!==16&&packing!==64)return
  const change=scenario(question,table.columns)
  if(change){
    const title=(he?'בדיקת תרחיש':'What-if calculation')+' · '+change.field
    const sql=scenarioSql(change,table.id)
    return {table:table.id,groups:[{checks:[],scenario:change}],packing,
      decisions:[{title,sql,action:'finish',program:'',terms:''}]}
  }
  const separate=orderedChecks(question),list=separate??orderedChecks(question,true)
  const rules=scope(list?.scope??'',table.columns)
  if(!rules)return
  const checks:Metric[]=[]
  const standalone=withoutPunctuation(question).match(/^(?:check|audit|verify) (?:the )?(.+?) (?:for gaps|for missing integers|for consecutive integers)$/u)
  const audit=standalone?resolve(table.columns,standalone[1]):rules.audit?rules.target:undefined
  if(standalone&&(!audit||!integer.test(audit.type)))return
  const parts=!list&&!standalone&&packing===64?authoredPortions(question,table):undefined
  const profile=!!parts&&profileRequest(parts.measure)
  let selected:Population|undefined
  if(parts&&(parts.by||parts.where||profile)){
    selected=population(parts,table.columns)
    if(!selected)return
  }
  if(parts&&!profile){
    const check=duplicateCheck(parts.measure,table.columns,selected??{by:[],filters:[],bound:[]},table.id)
    if(check){
      const title=he?'בדיקת כפילויות':'Duplicate keys'
      return {table:table.id,groups:[{checks:[],duplicates:check.keys}],packing,request:question,
        decisions:[{title,sql:check.sql,action:'finish',program:'',terms:''}]}
    }
  }
  if(profile){
    if(table.generatedRow&&table.columns[0]?.name!=='__row')return
    const names=new Set<string>()
    for(const col of table.columns.slice(table.generatedRow?1:0)){
      const key=normalize(col.name)
      if(!key||col.name.length>128||/[\p{C}]/u.test(col.name)||names.has(key)||
        !scalar(col)&&!/^(?:DOUBLE|REAL|FLOAT|FLOAT4|FLOAT8|DOUBLE PRECISION)$/iu.test(col.type))return
      names.add(key)
      const field=col.name
      checks.push({title:field,field,kind:'coverage',expr:'count('+table.id+'.'+quote(field)+')'})
    }
    if(!checks.length)return
  }else if(!standalone)for(const item of list?.items??[parts?.measure??question]){
    const check=metric(item,table.columns,rules.target??undefined,he)
    if(check)checks.push(check)
    else{
      const group=!list&&coordinated(item,table.columns,he)
      if(!group)return
      checks.push(...group)
    }
  }
  if(selected&&(checks.some(m=>m.kind==='count'&&m.field)||
    selected.filters.length&&checks.length>1&&checks.some(m=>m.kind==='count')))return
  const groups:Group[]=[],decisions:Decision[]=[]
  // Preserve legacy 16-check boundaries on resume. New scans pack by the
  // actual number of projected fields (means use two) and UTF-8 SQL bytes.
  const separateOps=separate||/\b(?:queries|operations|receipts)\b|שאילתות/iu.test(list?.scope??'')
  const by=selected?.by.map(quote)??[]
  const relation=' FROM '+table.id+(selected?.filters.length?' WHERE '+selected.filters.join(' AND '):'')+
    (by.length?' GROUP BY '+by.join(', ')+' ORDER BY '+by.join(', '):'')
  const encoder=new TextEncoder()
  let i=0
  do{
    const group:Group={checks:[],audit:i===0?audit?.name:undefined,scope:selected}
    const fields=[...by]
    if(selected&&!(checks.length===1&&checks[0].expr==='count(*)'))fields.push('count(*)')
    const extra=group.audit?auditColumns(group.audit):[]
    let sql='',distinct=0
    do{
      const check=checks[i+group.checks.length]
      // Avoid holding dozens of independent, potentially enormous hash
      // sets concurrently. Distinct keys can dominate all other work.
      if(check?.kind==='distinct'&&packing>16&&++distinct>4)break
      if(check){
        fields.push(check.expr)
        if(check.kind==='number')fields.push('count('+quote(check.field!)+')')
        if(check.kind==='coverage')fields.push('count(*) FILTER (WHERE '+table.id+'.'+quote(check.field!)+' IS NULL)')
      }
      if(fields.length+extra.length>64)break
      const candidate='SELECT '+[...fields,...extra].map((x,j)=>x+' AS v'+(j+1)).join(', ')+relation
      if(encoder.encode(candidate).length>8000)break
      sql=candidate
      if(check)group.checks.push(check)
    }while(!separateOps&&i+group.checks.length<checks.length&&group.checks.length<packing)
    if(!sql)return
    const title=profile?(he?'ערכים חסרים בעמודות':'Missing values in columns')+' '+(i+1)+'–'+(i+group.checks.length):
      group.checks.length===1?group.checks[0].title:group.audit?
      (he?'בדיקת רציפות':'Integer coverage')+' · '+group.audit:(he?'חישובים':'Calculations')+' '+(i+1)+'–'+(i+group.checks.length)
    i+=group.checks.length
    groups.push(group)
    decisions.push({title,sql,action:i>=checks.length?'finish':'explore',program:'',terms:''})
  }while(i<checks.length)
  if(selected&&groups.length!==1&&(!profile||by.length))return
  return {...(profile?{profile:true}:{}),decisions,groups,table:table.id,request:parts?question:undefined,packing}
}

function ensure(ok:unknown):asserts ok{
  if(!ok)throw Error('data_verification')
}
function whole(x:string|null){
  ensure(x!==null&&/^-?\d+(?:\.0+)?$/.test(x))
  return BigInt(x.split('.')[0])
}
// Keep source labels literal in Markdown. Embedded references and formatting
// must not create extra evidence links or hide neighboring group keys.
function code(value:string){
  const tick=String.fromCharCode(96)
  const clean=value.replace(/[\p{C}]/gu,c=>'\\u'+c.codePointAt(0)!.toString(16).padStart(4,'0'))
  const fence=tick.repeat(Math.max(0,...(clean.match(/\x60+/g)??[]).map(run=>run.length))+1)
  return fence+' '+clean+' '+fence
}
const safe=(s:string)=>/^[\p{L}\p{M}\p{N} _.·<>=-]+$/u.test(s)?
  s.replaceAll('>','＞').replaceAll('<','＜').replaceAll('_','\\_'):code(s)
function auditAnswer(column:string,row:(string|null)[],total:bigint,he:boolean){
  const [n,k,u,lo,hi,f]=row
  const present=whole(k),distinct=whole(u),fractional=whole(f)
  ensure(whole(n)===total&&total>=present&&present>=distinct&&distinct>=0n&&fractional>=0n&&fractional<=present)
  const label=safe(column)+' · '
  const duplicates=present-distinct,missing=total-present
  const facts=he?'חזרות מעבר לערכים הייחודיים '+duplicates+', ערכי null '+missing:
    'Repeated entries beyond the first '+duplicates+', nulls '+missing
  if(!present){ensure(lo===null&&hi===null);return label+(he?'אין ערכים לבדיקת רציפות.':'No non-null values to check for gaps.')}
  if(fractional)return label+facts+'. '+(he?'יש ערכים שאינם שלמים. לא ניתן לבדוק רציפות של מספרים שלמים.':
    'Non-integral values prevent an integer range check.')
  const low=whole(lo),high=whole(hi),span=high-low+1n,absent=span-distinct
  ensure(distinct>0n&&absent>=0n)
  return label+(he?'בין '+low+' ל־'+high+' חסרים '+absent+' מספרים שלמים. ':
    'From '+low+' through '+high+', '+absent+' missing '+(absent===1n?'integer':'integers')+'. ')+facts+'.'
}

// DuckDB AVG returns a double even for fixed-point input. Divide the
// original sum and count as integers and keep a fraction if it recurs.
export function mean(sum:string|null,n:string|null,total:bigint){
  const count=whole(n)
  ensure(count>=0n&&count<=total)
  if(!count){ensure(sum===null);return null}
  ensure(sum!==null&&/^-?\d+(?:\.\d+)?$/.test(sum))
  const scale=sum.split('.')[1]?.length??0
  const value=BigInt(sum.replace('.',''))
  const sign=value<0n?'-':''
  const numerator=value<0n?-value:value,denominator=count*10n**BigInt(scale)
  let a=numerator,b=denominator
  while(b)[a,b]=[b,a%b]
  const den=denominator/a,abs=numerator/a
  let remainder=abs%den
  if(!remainder)return sign+String(abs/den)
  let fraction=''
  while(remainder&&fraction.length<100){
    remainder*=10n
    fraction+=String(remainder/den)
    remainder%=den
  }
  return sign+(remainder?abs+'/'+den:abs/den+'.'+fraction)
}

function measureLines(checks:Metric[],row:(string|null)[],total:bigint,he:boolean,start=0){
  let j=start
  const result:string[]=[]
  const counts=new Map<string,Map<string,bigint>>()
  for(const m of checks){
    if(m.kind==='coverage'){
      const present=whole(row[j++]),missing=whole(row[j++])
      ensure(present>=0n&&missing>=0n&&present+missing===total)
      result.push(safe(m.title)+' · **'+missing+'** '+(he?'חסרים מתוך ':'missing out of ')+total)
      continue
    }
    const x=m.kind==='number'?mean(row[j++],row[j++],total):row[j++]
    if(['count','distinct','present','missing'].includes(m.kind)){
      const value=whole(x)
      ensure(value>=0n&&value<=total&&(m.expr!=='count(*)'||value===total))
      if(m.field&&m.kind!=='count'){
        const record=counts.get(m.field)??new Map<string,bigint>()
        record.set(m.kind,value)
        counts.set(m.field,record)
      }
    }else if(m.kind!=='number')ensure(x===null||numeric.test(x))
    // A short exact fraction, as 1/3, stays beside the number that a person can read.
    const shown=x===null?he?'אין ערכים':'No values':shownNumber(x)
    result.push(safe(m.title)+' · **'+shown+'**'+(!x?.includes('/')?'':x.length>7?he?' (מעוגל)':' (rounded)':he?' (מעוגל, בדיוק '+x+')':' (rounded, exactly '+x+')'))
  }
  for(const record of counts.values()){
    const present=record.get('present'),missing=record.get('missing'),distinct=record.get('distinct')
    if(present!==undefined&&missing!==undefined)ensure(present+missing===total)
    if(distinct!==undefined)ensure(distinct<=(present??total-(missing??0n)))
  }
  return result
}

function scopedAnswer(group:Group,step:DataStep,total:bigint,he:boolean,suffix:string){
  const {by,filters}=group.scope!
  const offset=by.length+(group.checks.length===1&&group.checks[0].expr==='count(*)'?0:1)
  const width=offset+group.checks.reduce((n,m)=>n+widthOf(m),0)
  const size=whole(step.total),received=BigInt(step.rows.length)
  ensure(!step.approximate&&step.columns.length===width&&received<=size&&
    step.columns.every((k,i)=>k==='v'+(i+1))&&(step.limited||received===size))
  if(by.length)ensure(size<=total)
  else ensure(size===1n&&received===1n&&!step.limited)
  const lines:string[]=[],keys=new Set<string>()
  let matched=0n,room=16000
  for(const row of step.rows){
    ensure(row.length===width)
    const key=row.slice(0,by.length)
    // A truncated group label cannot identify the population reliably.
    ensure(!key.some(v=>v?.length===1000&&v.endsWith('…')))
    const id=JSON.stringify(key)
    ensure(!keys.has(id))
    keys.add(id)
    const count=whole(row[by.length])
    ensure(count>=(by.length?1n:0n)&&count<=total)
    matched+=count
    const values=measureLines(group.checks,row,count,he,offset)
    if(!by.length){
      lines.push(...values.map(s=>s+suffix))
      continue
    }
    const label=by.map((name,i)=>safe(name)+' = '+(key[i]===null?(he?'חסר':'NULL'):code(JSON.stringify(key[i]))))
    if(offset>by.length)label.push((he?'שורות':'Rows')+' · '+count)
    const line=label.join(' · ')+'  \n'+values.join(' · ')+suffix
    room-=line.length
    if(room>=0)lines.push(line)
  }
  ensure(matched<=total&&matched+size-received<=total)
  if(!filters.length&&received===size)ensure(matched===total)
  const intro:string[]=[]
  if(filters.length)intro.push((he?'תנאים':'Filters')+' · '+filters.map(code).join(he?' וגם ':' and '))
  if(by.length){
    intro.push((he?'קבוצות מוצגות':'Groups shown')+' · '+lines.length+' / '+size+suffix)
    if(size>BigInt(lines.length))intro.push(he?'תצוגה חלקית. לא כל הקבוצות מוצגות.':'Partial display. Some groups are omitted.')
  }
  if(received===size)intro.push((he?'שורות תואמות':'Matching rows')+' · '+matched+' / '+total+suffix)
  return [...intro,...lines]
}

export function exactAnswer(plan:ExactPlan,d:DataReceipt,locale:Locale,partial?:()=>void){
  const steps=d.investigation?.steps
  ensure(steps?.length)
  const he=locale==='he',offset=stepOffset(d),lines:string[]=[]
  if(d.complete||plan.multi&&!d.investigation?.stop)ensure(offset+steps.length===plan.groups.length)
  if(plan.profile){
    if(d.limited)return he?'התוצאה חלקית. צמצמו את מספר הקבוצות כדי לאמת את כל הספירות.':
      'Only a preview was returned. Narrow the groups to verify all counts.'
    if(!d.complete)return he?'הבדיקה נעצרה לפני אימות כל העמודות.':'The check stopped before all columns could be verified.'
    ensure(!offset&&!d.approximate&&d.plan.sql===plan.decisions.at(-1)?.sql)
    lines.push(he?'הספירה כוללת ערכי NULL בלבד לאחר קריאת הנתונים.':'Missing values are SQL NULLs after import.')
  }
  let profileTotal:bigint|undefined,profileMatched:bigint|undefined
  for(const [i,s] of steps.entries()){
    const group=plan.groups[offset+i]
    const suffix=' [Q'+(offset+i+1)+']'
    ensure(group&&s.counts.length===1&&s.counts[0].id===(group.source?.id??plan.table))
    if(group.source){
      ensure(s.sources.length===1&&s.sources[0]===group.source.name&&!s.preview&&!s.approximate&&!s.limited&&
        !s.program&&!!s.sql)
      lines.push('**'+(he?'טבלה':'Table')+' '+group.source.id+'** · '+code(group.source.name)+suffix)
    }
    const total=whole(s.counts[0].rows)
    ensure(total>=0n)
    if(group.duplicates){
      ensure(!offset&&steps.length===1&&!d.investigation?.stop&&!d.approximate&&d.plan.sql===plan.decisions[0].sql)
      if(group.duplicates.list){
        const answer=duplicateList(group.duplicates,s,total,he,suffix,code)
        ensure(d.complete?!!d.limited===!!s.limited:d.limited&&answer.partial)
        if(answer.partial)partial?.()
        lines.push(answer.text)
        continue
      }
      ensure(d.complete&&!d.limited)
      lines.push(duplicateAnswer(group.duplicates,s,total,he,suffix,code))
      continue
    }
    if(group.scenario){
      ensure(d.complete&&!d.approximate&&s.sql&&d.plan.sql===plan.decisions[offset+i].sql)
      lines.push(scenarioAnswer(group.scenario,s,total,he,safe)+suffix)
      continue
    }
    if(plan.profile){
      ensure(!s.preview&&!s.limited&&!s.approximate&&!s.program&&!!s.sql&&group.scope)
      ensure(profileTotal===undefined||profileTotal===total)
      profileTotal=total
      if(!group.scope.by.length){
        ensure(s.rows.length===1&&s.rows[0].length>0)
        const matched=whole(s.rows[0][0])
        ensure(profileMatched===undefined||profileMatched===matched)
        profileMatched=matched
      }
    }
    if(s.preview)continue
    if(group.scope){
      const report=scopedAnswer(group,s,total,he,suffix)
      // All ungrouped batches have the same checked scope and population.
      if(plan.profile&&i)report.splice(0,group.scope.filters.length?2:1)
      lines.push(...report)
      continue
    }
    const fields=group.checks.reduce((n,m)=>n+widthOf(m),0)
    ensure(s.total==='1'&&!s.limited&&s.rows.length===1&&s.columns.length===fields+(group.audit?6:0)&&
      s.columns.length===s.rows[0].length&&s.columns.every((x,j)=>x==='v'+(j+1)))
    const row=s.rows[0]
    lines.push(...measureLines(group.checks,row,total,he).map(s=>s+suffix))
    if(group.audit)lines.push(auditAnswer(group.audit,row.slice(fields),total,he)+suffix)
  }
  if(plan.multi&&plan.omitted?.length){
    lines.push((he?'טבלאות ללא עמודות או תנאים תואמים':'Tables lacking compatible fields or filters')+' · '+
      plan.omitted.map(t=>t.id+' '+code(t.name)).join(', '))
    partial?.()
  }
  if(plan.multi&&plan.documentSources){
    const notice=(he?'מסמכים מחוץ לחישובי הטבלאות':'Documents outside the structured-table calculations')+' · '+plan.documentSources
    lines.push(notice)
    if(!d.warnings.includes(notice))d.warnings.push(notice)
  }
  return lines.join('\n\n')
}
