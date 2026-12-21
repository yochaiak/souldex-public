import type {DataCatalog,DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import type {ExactPlan} from './dataExact'
import {integer,scalar} from './dataExactScope'

export type Measure={op:string,column:string,type:string}
export type Recheck={metrics:Measure[],filters:(Measure&{value:string})[],header:boolean|null,
  total:string,matched:string,values:(string|null)[],binding:'literal'|'parameter'}

// This is a projection of already verified work. It carries neither the
// prompt nor SQL. If any part cannot be represented, omit the entire offer.
export function recheck(d:DataReceipt,refs:DatasetRef[],catalog:DataCatalog,compiled?:ExactPlan):Recheck|undefined{
  const ref=refs[0],table=catalog.tables[0]
  if(refs.length!==1||ref.files!==1||ref.directory||ref.skipped||ref.live||
    !/\.(csv|tsv|parquet|arrow|feather)$/i.test(ref.name)||d.version!==ref.version||
    catalog.total!==1||catalog.skipped||catalog.partial||table?.id!=='t0'||table.kind!=='table'||
    !d.complete||d.limited||d.approximate||d.fallback||!d.verification?.operations||d.plan.program||
    d.citations.length||d.verification.review?.rejected)return
  let metrics:{op:string,column:string}[]=[],filters:DataPlan['filters']
  let total=d.total,matched=d.matched,values=d.rows[0]
  const plan=d.plan
  if(compiled){
    const group=compiled.groups[0],step=d.investigation?.steps[0]
    if(compiled.table!=='t0'||compiled.profile||compiled.groups.length!==1||!group||group.audit||
      group.scenario||group.scope?.by.length||!d.investigation?.compiled||d.investigation.steps.length!==1||
      !step||step.preview||step.program||step.limited||step.approximate||step.rows.length!==1||
      plan.sql!==compiled.decisions[0].sql||step.counts.length!==1||step.counts[0].id!=='t0')return
    filters=group.scope?.bound??[]
    total=step.counts[0].rows
    matched=group.scope?step.rows[0][0]??'':total
    values=step.rows[0].slice(group.scope&&!(group.checks.length===1&&group.checks[0].expr==='count(*)')?1:0)
    for(const m of group.checks){
      if(m.kind==='count'&&m.field||m.kind==='coverage')return
      metrics.push({op:m.kind==='present'?'count':m.kind==='number'?'avg':m.kind,column:m.field??''})
    }
  }else{
    if(plan.kind!=='query'||plan.table!=='t0'||plan.join||plan.terms||plan.group.length||
      plan.sql||plan.tables?.length||d.rows.length!==1||d.investigation)return
    filters=plan.filters
    metrics=plan.metrics.map(m=>({op:m.op==='mean'?'avg':m.op,column:m.op==='count'&&m.column==='*'?'':m.column}))
  }
  if(!metrics.length||metrics.length>64||filters.length>16||!values||!/^\d+$/.test(matched))return
  const bound=(op:string,column:string,metric:boolean)=>{
    if(metric&&op==='count'&&!column)return {op,column:'',type:''}
    const field=table.columns.filter(c=>c.name===column)
    if(field.length!==1||!scalar(field[0])||column==='__row'||/[\p{C}]/u.test(column)||column.length>128||
      metric&&['sum','min','max','avg'].includes(op)&&!integer.test(field[0].type))return
    return {op,column,type:field[0].type}
  }
  const result:Recheck={metrics:[],filters:[],header:/\.[ct]sv$/i.test(ref.name)?
    table.warnings.includes('First record interpreted as column headers.'):null,
    total,matched,values,binding:compiled?'literal':'parameter'}
  if(result.header===false)return // positional headers may silently change meaning
  for(const {column,op,value} of filters){
    const field=bound(op,column,false)
    if(!field||!['=','!=','<','>','<=','>=','is_null','not_null','contains'].includes(op)||
      typeof value!=='string'||value.length>256||/[\p{C}]/u.test(value))return
    result.filters.push({...field,value:['is_null','not_null'].includes(op)?'':value})
  }
  for(const {column,op} of metrics){
    const field=bound(op,column,true)
    if(!field||!['sum','min','max','avg','count','missing','distinct'].includes(op))return
    result.metrics.push(field)
  }
  if(values.length!==metrics.length+(compiled?metrics.filter(m=>m.op==='avg').length:0)||
    values.some(v=>v!==null&&!/^-?\d+(?:\.\d+)?$/.test(v)))return
  if(metrics.some(m=>['sum','avg','min','max'].includes(m.op))&&table.columns.some(c=>
    /^(currency|currency_code|ccy|מטבע|קוד מטבע)$/iu.test(c.name)&&
    !filters.some(f=>f.column===c.name&&f.op==='=')))return
  return result
}
