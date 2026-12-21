// Independently constructed ordinary exact native SQL controls. The endpoint
// method checks both possible signed maps. The stronger method adds a first
// moment necessary test and retains independently measured monetary operands.
const bound=1000000000000n,limit=100000000n,cap=64
const quote=n=>'"'+n.replaceAll('"','""')+'"'
const canon=n=>n.trim().replace(/\s+/gu,' ').toLowerCase()
const numeric=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT)|HUGEINT|DECIMAL\(\d+,\d+\))$/iu
const text=/^(?:VARCHAR|TEXT|STRING)$/iu
function check(x){if(!x)throw Error('control_verification')}
function integer(x){check(typeof x==='string'&&/^(?:0|-?[1-9]\d*)$/u.test(x));return BigInt(x)}
function gcd(a,b){return b===0n?a:gcd(b,a%b)}
function field(table,key){const matches=table.columns.filter(c=>canon(c.name)===canon(key));return matches.length===1?matches[0]:undefined}
const typeOk=(col,table)=>numeric.test(col.type)&&!(col.type.startsWith('DECIMAL')&&table.warnings.some(w=>/source rounding may apply/iu.test(w)))
function candidates(rows,moment,squares){
  if(rows[0].n!==rows[1].n||rows[0].n<3n)return []
  const result=[],n=rows[0].n
  for(const [i,l] of rows[0].profiles.entries())for(const [j,r] of rows[1].profiles.entries()){
    if(l[0]!==n||l[1]!==n||r[0]!==n||r[1]!==n||l[2]>=l[3]||r[2]>=r[3])continue
    const dx=l[3]-l[2],dy=r[3]-r[2],g=gcd(dx,dy),q=dx/g
    for(const reverse of [0,1]){
      const p=(reverse?-dy:dy)/g,b=q*r[reverse?3:2]-p*l[2]
      if(moment&&p*l[4]+n*b!==q*r[4])continue
      // Independently expand the translated quadratic identity over exact
      // unbounded JS integers. The SOUL runtime uses reduced division.
      if(squares&&l[5]!==undefined&&r[5]!==undefined){
        const a=p*p*l[5]+2n*p*b*l[4]+n*b*b
        if(a!==q*q*r[5])continue
      }
      result.push({i,j,reverse,p,b,q})
    }
  }
  return result
}
function source(table,key,mapping,right,project=[]){
  const norm=`CAST(${quote(key)} AS HUGEINT)`,n=v=>`CAST('${v}' AS HUGEINT)`
  return `(SELECT ${right?`${n(mapping.q)} * ${norm}`:`${n(mapping.p)} * ${norm} + ${n(mapping.b)}`} AS match_key${project.length?', '+project.join(', '):''} FROM ${table.id}) ${right?'r':'l'}`
}
const joinedLabels=['joined_rows','matched_rows','valid_rows','left_total_minor','right_total_minor','difference_minor','equal_rows','different_rows','absolute_difference_minor','first_excess_minor','second_excess_minor']
export function affineControl({request,version,policy},moment){
  const squares=moment==='squares'
  let learned,totals=new Map(),totalTurns=new Map()
  const query=async(tables,sql,labels,length)=>{
    const plan={kind:'investigate',format:'none',table:tables[0].id,tables:tables.map(t=>t.id),join:'',left:'',right:'',filters:[],group:[],metrics:[],descending:false,limit:0,sort:'',terms:'',explain:false,program:'',sql}
    const d=await request({op:'query',plan,threads:2,batch:32768,passages:8})
    check(d.version===version&&d.complete&&!d.limited&&!d.approximate&&!d.fallback&&d.plan.sql===sql&&JSON.stringify(d.columns)===JSON.stringify(labels)&&
      d.rows.length===length&&d.rows.every(row=>row.length===labels.length)&&d.total===String(length)&&d.matched===d.total&&d.counts?.length===tables.length&&
      tables.every(t=>d.counts.some(c=>c.id===t.id)&&d.sources.includes(t.name)))
    return d
  }
  async function discover(){
    const catalog=await request({op:'inspect',hint:''})
    check(catalog.version===version)
    if(catalog.total!==2||catalog.partial||catalog.skipped||catalog.tables.length!==2||catalog.tables.some(t=>t.kind!=='table'||t.columnCount!==t.columns.length))return null
    const tables=catalog.tables,columns=tables.map(t=>t.columns.filter(c=>c.name!=='__row'&&field(t,c.name)===c&&typeOk(c,t)))
    if(columns.some(x=>!x.length||x.length>8))return null
    const rows=[]
    for(const [side,table] of tables.entries()){
      const expressions=['count(*)'],projections=[]
      for(const [i,column] of columns[side].entries()){
        const raw=quote(column.name),v=`CAST(${raw} AS HUGEINT)`,predicate=`${raw} BETWEEN -${bound} AND ${bound} AND ${raw} = ${v}`
        if(squares){
          const k=`k${i}`
          projections.push(`CASE WHEN ${predicate} THEN ${v} ELSE NULL END AS ${k}`)
          expressions.push(`count(${k})`,`count(DISTINCT ${k})`,`min(${k})`,`max(${k})`,`sum(${k})`,`sum(${k} * ${k})`)
        }else for(const term of ['count(*)',`count(DISTINCT ${raw})`,`min(${v})`,`max(${v})`,...(moment?[`sum(${v})`]:[])]) expressions.push(`${term} FILTER (WHERE ${predicate})`)
      }
      const source=squares?`(SELECT ${projections.join(', ')} FROM ${table.id}) profile`:table.id
      const labels=expressions.map((_,i)=>`v${i+1}`),d=await query([table],`SELECT ${expressions.map((expr,i)=>`${expr} AS ${labels[i]}`).join(', ')} FROM ${source}`,labels,1)
      const [n,...values]=d.rows[0],population=integer(n),profiles=[],width=squares?6:moment?5:4
      check(d.counts[0].rows===n&&population>=0n&&population<=limit)
      for(let pos=0;pos<values.length;pos+=width){
        const [p,k,lo,hi,s,s2]=values.slice(pos,pos+width),present=integer(p),distinct=integer(k)
        check(present>=0n&&distinct>=0n&&distinct<=present&&present<=population)
        if(!present){check(lo===null&&hi===null&&(!moment||s===null)&&(!squares||s2===null));profiles.push([present,distinct,0n,0n,0n,...(squares?[0n]:[])]);continue}
        const min=integer(lo),max=integer(hi),sum=moment?integer(s):0n
        check(min>=-bound&&max<=bound&&min<=max&&(!moment||sum>=min*present&&sum<=max*present))
        if(squares){const squared=integer(s2);check(squared>=0n&&squared<=present*bound*bound);profiles.push([present,distinct,min,max,sum,squared])}
        else profiles.push([present,distinct,min,max,sum])
      }
      rows.push({n:population,profiles})
    }
    const possible=candidates(rows,moment,squares),matches=[],pruned=squares?candidates(rows,moment,false).length-possible.length:0
    if(possible.length>cap)return {refused:'verification_budget',candidateCount:possible.length}
    for(let start=0;start<possible.length;start+=2){
      const batch=possible.slice(start,start+2),sql=batch.map(m=>`SELECT ${m.i} AS left_column, ${m.j} AS right_column, ${m.reverse} AS reversed, count(*) AS left_rows, count(r.match_key) AS matched_rows FROM ${source(tables[0],columns[0][m.i].name,m,false)} LEFT JOIN ${source(tables[1],columns[1][m.j].name,m,true)} ON l.match_key = r.match_key`).join(' UNION ALL ')
      const d=await query(tables,sql,['left_column','right_column','reversed','left_rows','matched_rows'],batch.length)
      for(const m of batch){
        const found=d.rows.filter(row=>row[0]===String(m.i)&&row[1]===String(m.j)&&row[2]===String(m.reverse))
        check(found.length===1&&integer(found[0][3])===rows[0].n&&integer(found[0][4])<=rows[0].n&&integer(found[0][4])>=0n)
        if(integer(found[0][4])===rows[0].n)matches.push(m)
      }
    }
    if(matches.length!==1)return {refused:matches.length?'ambiguous':'none',candidateCount:possible.length}
    const m=matches[0],keys=[columns[0][m.i].name,columns[1][m.j].name],population=String(rows[0].n)
    return {tables,keys,m,population,relation:{version:3,transform:[m.p,m.b,m.q].map(String),left:{name:tables[0].name,key:keys[0]},right:{name:tables[1].name,key:keys[1]},population,candidates:possible.length,...(squares?{squaredPruned:pruned}:{})}}
  }
  return async (question,equivalence)=>{
    try{
      await request({op:'list'})
      if(/^(?:please )?(?:discover|find|identify|learn) an exact transformed key between (?:the )?(?:two selected|two|selected) tables[.!?]?$/iu.test(question)){
        totals=new Map();totalTurns=new Map();learned=await discover();await request({op:'list'})
        return learned?.relation?{content:'Verified one transformed integer key.',data:{verification:{relation:learned.relation},rows:[]}}:{content:`No unique complete transformation (${learned?.refused??'unsupported'}).`}
      }
      const match=/^(?:please )?reconcile "([^"]+)" (?:with|against) "([^"]+)" using the discovered key in ([A-Z]{3}) minor units; currency fields "([^"]+)" and "([^"]+)"[.!?]?$/iu.exec(question)
      if(!match||!learned?.relation){learned=undefined;totals.clear();totalTurns.clear();return {content:'No verified current key or explicit authored amount and currency.'}}
      if(policy==='off'||!moment){
        if(policy==='off'){const prior=learned;learned=await discover();if(!learned?.relation||JSON.stringify(learned.relation)!==JSON.stringify(prior.relation))return {content:'Reverification failed.'}}
        totals.clear();totalTurns.clear()
      }
      const {tables,keys,m,population,relation}=learned,amounts=[match[1],match[2]],currencies=[match[4],match[5]],currency=match[3].toUpperCase()
      if(amounts.some((key,i)=>{const v=field(tables[i],key),ccy=field(tables[i],currencies[i]);return !v||!ccy||key===keys[i]||v===ccy||!numeric.test(v.type)||!text.test(ccy.type)})){
        learned=undefined;totals.clear();totalTurns.clear();return {content:'Unsupported amount or currency fields.'}
      }
      const operandKeys=amounts.map((a,i)=>JSON.stringify([i,a,currencies[i],currency]))
      const comparisons=equivalence?.comparisons??[[],[]],width=Math.max(...comparisons.map(v=>v.length))
      const remembered=operandKeys.map((key,i)=>comparisons[i].length?undefined:totals.has(key)?key:
        equivalence?.findTotal?.(key,[...totals.keys()]))
      const missing=[0,1].filter(i=>!remembered[i])
      const direct=remembered.map(key=>key?totals.get(key):undefined)
      if(equivalence?.reusedTotals)for(const [i,key] of remembered.entries())if(key){
        const [,amount,currencyField]=JSON.parse(key)
        equivalence.reusedTotals.push({side:i,total:String(direct[i]),fromTurn:totalTurns.get(key),
          ...(key!==operandKeys[i]?{fromFields:{amount,currencyField}}:{})})
      }
      const val=name=>`CAST(${quote(name)} AS HUGEINT)`,valid=i=>`${quote(amounts[i])} = ${val(amounts[i])} AND ${quote(currencies[i])} = '${currency}'`
      if(missing.length){
        const labels=['side','population','valid_rows','total_minor',...Array.from({length:width},(_,i)=>'e'+i)]
        const sql=missing.map(i=>{
          const extras=Array.from({length:width},(_,j)=>{
            const pair=comparisons[i][j]
            return (pair?`sum(CASE WHEN ${quote(pair.field)} = ${quote(pair.candidate)} THEN 1 ELSE 0 END)`:'NULL')+' AS '+labels[4+j]
          })
          return `SELECT ${i} AS side, count(*) AS population, count(*) FILTER (WHERE ${valid(i)}) AS valid_rows, sum(${val(amounts[i])}) FILTER (WHERE ${valid(i)}) AS total_minor${width?', '+extras.join(', '):''} FROM ${tables[i].id}`
        }).join(' UNION ALL ')
        const d=await query(missing.map(i=>tables[i]),sql,labels,missing.length)
        if(width){
          check(d.sql&&!d.citations.length&&d.sources.length===new Set(missing.map(i=>tables[i].name)).size)
          check(missing.every(i=>d.counts.some(v=>v.id===tables[i].id&&v.rows===population)&&d.rows.filter(row=>row[0]===String(i)).length===1))
          for(const row of d.rows){
            const side=Number(row[0]),counts=row.slice(4)
            check(row[1]===population&&counts.every((v,j)=>j<comparisons[side].length?integer(v)>=0n&&integer(v)<=BigInt(population):v===null))
            const yes=counts.slice(0,comparisons[side].length).map(v=>v===population)
            if(equivalence?.requireAll&&yes.some(v=>!v)){
              await request({op:'list'})
              return {content:'No unique previously verified financial field recipe matches these tables. Specify both amount fields, currency and both currency fields.'}
            }
            if(equivalence)equivalence.results[side]=yes
          }
        }
        if(d.rows.some(row=>row[1]!==population||row[2]!==population||row[3]===null)){learned=undefined;totals.clear();totalTurns.clear();return {content:'Currency or integer amounts could not be verified.'}}
        for(const row of d.rows){
          check(row[0]==='0'||row[0]==='1')
          const side=Number(row[0]),key=operandKeys[side]
          direct[side]=integer(row[3]);totals.set(key,direct[side])
          if(equivalence?.turnId)totalTurns.set(key,equivalence.turnId)
        }
      }
      const from=tables.map((table,i)=>source(table,keys[i],m,!!i,[`${quote(amounts[i])} AS measure_value`,`${quote(currencies[i])} AS currency_value`]))
      const a='CAST(l.measure_value AS HUGEINT)',b='CAST(r.measure_value AS HUGEINT)',integral=`l.measure_value = ${a} AND r.measure_value = ${b} AND l.currency_value = '${currency}' AND r.currency_value = '${currency}'`
      const sql=`SELECT count(*) AS joined_rows, count(r.match_key) AS matched_rows, count(*) FILTER (WHERE ${integral}) AS valid_rows, sum(${a}) AS left_total_minor, sum(${b}) AS right_total_minor, sum(${a} - ${b}) AS difference_minor, count(*) FILTER (WHERE ${a} = ${b}) AS equal_rows, count(*) FILTER (WHERE ${a} <> ${b}) AS different_rows, sum(abs(${a} - ${b})) AS absolute_difference_minor, sum(CASE WHEN ${a} > ${b} THEN ${a} - ${b} ELSE 0 END) AS first_excess_minor, sum(CASE WHEN ${b} > ${a} THEN ${b} - ${a} ELSE 0 END) AS second_excess_minor FROM ${from[0]} LEFT JOIN ${from[1]} ON l.match_key = r.match_key`
      const d=await query(tables,sql,joinedLabels,1),r=d.rows[0].map(integer)
      check(r.slice(0,3).every(n=>n===BigInt(population))&&r[3]===direct[0]&&r[4]===direct[1]&&r[3]-r[4]===r[5]&&
        r[6]+r[7]===r[0]&&r[8]>=0n&&r[9]>=0n&&r[10]>=0n&&r[9]+r[10]===r[8]&&r[9]-r[10]===r[5]&&(r[7]===0n)===(r[8]===0n))
      // Bounded conventional operand retention equivalent in authority scope.
      if(equivalence?.findTotal){
        for(const [i,prior] of remembered.entries()){const key=prior??operandKeys[i],total=totals.get(key);totals.delete(key);totals.set(key,total)}
      }
      while(totals.size>8){const key=totals.keys().next().value;totals.delete(key);totalTurns.delete(key)}
      await request({op:'list'})
      return {content:'Verified exact currency and every matched pair.',data:{rows:d.rows,verification:{relation:{...relation,reconciliation:{currency,leftAmount:amounts[0],rightAmount:amounts[1]}}}}}
    }catch(e){learned=undefined;totals.clear();totalTurns.clear();return {content:'Exact control withheld: '+e.message}}
  }
}
