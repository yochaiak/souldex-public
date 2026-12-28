import type {DataCatalog,DataColumn,DataPlan,DataReceipt} from './dataTypes'
import type {Locale} from './kinds'
import {integer,population,portions,refineWhere,resolve} from './dataExactScope'
import {dataNotice,metricCaptions} from './dataDisplay'
import {shownRows} from './dataDigits'

const numeric=(c:DataColumn)=>integer.test(c.type)||/^(?:DOUBLE|REAL|FLOAT4?|FLOAT8|DOUBLE PRECISION)$/iu.test(c.type)
type Metric=DataPlan['metrics'][number]

/** Compile only explicit, fully bound statistical requests. */
export function statisticsPlan(question:string,catalog:DataCatalog):DataPlan|undefined{
  if(catalog.total!==1||catalog.tables.length!==1||catalog.partial||catalog.skipped)return
  const table=catalog.tables[0]
  if(table.kind!=='table'||!/^t\d+(?:_\d+)?$/.test(table.id)||
    table.columnCount!==undefined&&table.columnCount!==table.columns.length)return
  const parts=portions(question)
  if(!parts)return
  const measure=parts.measure.trim().replace(/^(?:please )?(?:calculate|compute|show|what is|give me|חשב|הצג|מהו|מהי|מה) /iu,'')
    .replace(/^(?:the |את )/iu,'')
  let op='',column='',other='',second='',chronological=false
  const basic=/^(median|sample variance|variance|sample standard deviation|standard deviation|stddev|חציון|שונות במדגם|שונות|סטיית תקן במדגם|סטיית תקן) (?:of |של )?(.+)$/iu.exec(measure)
  const quantile=/^(\d{1,3})(?:st|nd|rd|th) percentile (?:of )?(.+)$/iu.exec(measure)??
    /^אחוזון (\d{1,3}) (?:של )?(.+)$/u.exec(measure)
  const pair=/^(?:pearson correlation|correlation|מתאם פירסון|מתאם) (?:between |of |בין )(.+?) (?:and|versus|לבין) (.+)$/iu.exec(measure)
  const regression=/^(?:ordinary least squares |linear )?regression (?:of )(.+?) (?:on|against) (.+)$/iu.exec(measure)??
    /^רגרסיה ליניארית (?:של )?(.+?) (?:על|לפי) (.+)$/u.exec(measure)
  const welch=/^(?:welch(?:'s)? t-test|מבחן Welch) (?:comparing |between |בין )(.+?) (?:and|versus|לבין) (.+)$/iu.exec(measure)
  const time=/^(?:one-step linear forecast of|תחזית ליניארית לצעד אחד של) (.+?)(?: ordered)?$/iu.exec(measure)
  if(basic){
    const name=basic[1].toLowerCase()
    op=name==='median'||name==='חציון'?'median':name.includes('variance')||name.startsWith('שונות')?'variance':'stddev'
    column=basic[2]
  }else if(quantile){
    const rank=Number(quantile[1])
    if(!Number.isInteger(rank)||rank<0||rank>100)return
    op='quantile'
    column=quantile[2]
    other=rank===100?'1':rank===0?'0':'0.'+String(rank).padStart(2,'0').replace(/0$/,'')
  }else if(pair||regression||welch){
    const fields=pair??regression??welch!
    op=pair?'correlation':regression?'regression':'t_test'
    column=fields[1];second=fields[2]
  }else if(time&&parts.by){
    op='forecast';column=time[1];second=parts.by;chronological=true
  }else return
  const field=resolve(table.columns,column)
  if(!field||!numeric(field))return
  column=field.name
  if(second){
    const s=resolve(table.columns,second)
    if(!s||!numeric(s)&&!(chronological&&/^(?:DATE|TIMESTAMP(?:_[A-Z]+)?)$/iu.test(s.type)))return
    other=s.name
  }
  const special=['forecast','regression','t_test'].includes(op)
  const selected=population({...parts,by:chronological?'':parts.by},table.columns)
  if(!selected||special&&selected.by.length)return
  const metric:Metric={op,column,other}
  const metrics:Metric[]=[metric]
  if(!special){
    metrics.push({op:'count',column:'*',other:''})
    for(const name of new Set([column,...(op==='correlation'?[other]:[])]))
      metrics.push({op:'count',column:name,other:''},{op:'missing',column:name,other:''})
    if(op==='median'||op==='quantile')metrics.push({op:'min',column,other:''},{op:'max',column,other:''})
  }
  return {kind:'query',table:table.id,join:'',left:'',right:'',terms:'',filters:selected.bound,group:selected.by,
    metrics,sort:'',descending:false,limit:100,format:'none',explain:false}
}

type StatisticalContext={prior?:DataReceipt,previous?:string}
export function scopedStatistics(question:string,catalog:DataCatalog,context:StatisticalContext,
  inherited:boolean):{request:string,plan:DataPlan}|undefined{
  const {prior,previous}=context
  const follow=/^(?:and |what about |how about |ומה לגבי |ומה עם |ו(?=כאשר |לפי ))/iu
  const q=question.trim().replace(follow,'')
  const fragment=/^(?:where|by|group by|כאשר|לפי) /iu.test(q)
  const explicit=statisticsPlan(question,catalog)
  if(!inherited&&!fragment&&!follow.test(question.trim())&&explicit)return {request:question,plan:explicit}
  if(!prior?.complete||prior.limited||prior.fallback||!prior.statisticRequest||!previous||
    prior.version!==catalog.version||!prior.verification?.operations)return
  const old=statisticsPlan(prior.statisticRequest,catalog),parts=portions(prior.statisticRequest)
  if(!old||!parts||JSON.stringify(old.metrics)!==JSON.stringify(prior.plan.metrics)||
    JSON.stringify(old.group)!==JSON.stringify(prior.plan.group)||
    JSON.stringify(old.filters)!==JSON.stringify(prior.plan.filters)||prior.plan.table!==old.table)return
  try{verifyStatistics(prior,old)}catch{return}
  if(!fragment&&!follow.test(question.trim()))return
  const next=portions(fragment?parts.measure+' '+q:q)
  if(!next)return
  // The "by" fragment changes grouping. For a forecast it denotes
  // chronology, so only an explicit filter fragment inherits its scope.
  if(old.metrics[0].op==='forecast'&&(!fragment||!next.where||next.by))return
  const by=next.by||parts.by
  const where=next.where&&parts.where?
    refineWhere(parts.where,next.where,catalog.tables[0].columns,/^(?:and |ו(?=כאשר ))/iu.test(question.trim())):next.where||parts.where
  if(where===undefined)return
  const request=next.measure+(by?' by '+by:'')+(where?' where '+where:'')
  const plan=statisticsPlan(request,catalog)
  if(plan)return {request,plan}
}

function ensure(ok:unknown):asserts ok{
  if(!ok)throw Error('data_verification')
}
function number(value:unknown){
  ensure(typeof value==='string'&&/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value))
  const n=Number(value)
  ensure(Number.isFinite(n))
  return n
}
function count(value:unknown,total:bigint){
  ensure(typeof value==='string'&&/^\d{1,39}$/.test(value))
  const n=BigInt(value)
  ensure(n<=total)
  return n
}

/** Verify result shape, sample coverage, finite values and statistic-specific identities. */
export function verifyStatistics(d:DataReceipt,plan:DataPlan){
  ensure(d.complete&&d.approximate&&d.plan.kind==='query'&&d.columns.length&&d.rows.length<=100)
  const metric=plan.metrics[0],total=BigInt(d.matched)
  const special=metric.op==='regression'||metric.op==='forecast'||metric.op==='t_test'
  if(special){
    const expected=metric.op==='t_test'?['Welch t','two-sided p','n1','n2','95% CI lower','95% CI upper']:
      [metric.op==='forecast'?'next_period':'slope',metric.op==='forecast'?'slope':'intercept','R²','observations',
        metric.op==='forecast'?'95% PI lower':'95% CI lower',metric.op==='forecast'?'95% PI upper':'95% CI upper']
    ensure(d.columns.join('\0')===expected.join('\0')&&d.rows.length===1&&d.rows[0].length===6&&!d.limited)
    const row=d.rows[0],values=row.map(number)
    if(metric.op==='t_test')ensure(values[1]>=0&&values[1]<=1&&count(row[2],total)>=2n&&
      count(row[3],total)>=2n&&values[4]<=values[5])
    else{
      const n=count(row[3],total)
      ensure(values[2]>=0&&values[2]<=1&&values[4]<=values[0]&&values[0]<=values[5]&&
        n>=(metric.op==='forecast'?4n:3n)&&(metric.op!=='forecast'||n===total))
    }
    return
  }
  const basic=metric.op+'('+metric.column+(['correlation','quantile'].includes(metric.op)?', '+metric.other:'')+')'
  const expected=[...plan.group,basic,'count',...plan.metrics.slice(2).map(m=>m.op+'('+m.column+')')]
  ensure(d.columns.join('\0')===expected.join('\0')&&(plan.group.length||d.rows.length===1))
  const seen=new Set<string>()
  let matched=0n
  for(const row of d.rows){
    const start=plan.group.length
    ensure(row.length===expected.length)
    const key=JSON.stringify(row.slice(0,start))
    ensure(!seen.has(key));seen.add(key)
    const n=count(row[start+1],total)
    matched+=n
    const present=count(row[start+2],n),missing=count(row[start+3],n)
    ensure(present+missing===n)
    if(metric.op==='correlation'&&expected.length>start+4){
      const paired=count(row[start+4],n),absent=count(row[start+5],n)
      ensure(paired+absent===n)
      if(row[start]!==null)ensure(paired>=2n&&present>=2n)
    }
    if(row[start]!==null){
      const value=number(row[start])
      if(metric.op==='correlation')ensure(value>=-1&&value<=1)
      if(['stddev','variance'].includes(metric.op))ensure(present>=2n&&value>=0)
      if(['median','quantile'].includes(metric.op)){
        ensure(present>0n)
        const low=number(row[start+4]),high=number(row[start+5])
        const rounding=Math.max(Math.abs(low),Math.abs(high),Math.abs(value),1)*1e-12
        ensure(low<=high&&value>=low-rounding&&value<=high+rounding)
      }
    }else if(['median','quantile'].includes(metric.op))ensure(present===0n&&row[start+4]===null&&row[start+5]===null)
  }
  ensure(matched<=total&&(d.limited||matched===total))
}

export function statisticsText(d:DataReceipt,locale:Locale){
  const clean=(s:string)=>s.replace(/[\p{C}\[\]<>*_#~|]/gu,' ').slice(0,260)
  const captions=metricCaptions(d,locale)
  const fields=d.columns.map((col,i)=>captions?.[i]?captions[i]!.label+
    (captions[i]!.fields.length?' '+captions[i]!.fields.join(', '):''):col)
  const values=d.rows.length===1?fields.map((field,i)=>clean(field)+' · **'+clean(shownRows(d)[0][i]??'∅')+'**'):[]
  return [...values,...d.warnings.map(w=>clean(dataNotice(w,locale)))].join('\n\n')
}
