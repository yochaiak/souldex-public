import {affineControl} from './cycle5-affine-control.mjs'

const shorthand=/^(?:please )?reconcile using the learned (equivalent )?fields and the discovered key[.!?]?$/iu
const discovery=/^(?:please )?(?:discover|find|identify|learn) an exact transformed key between (?:the )?(?:two selected|two|selected) tables[.!?]?$/iu
const teach=/;\s*learn equivalent field names[.!?]?$/iu
const explicit=/^(?:please )?reconcile "((?:[^"]|"")+)" (?:with|against) "((?:[^"]|"")+)" using the discovered key in ([A-Z]{3}) minor units; currency fields "((?:[^"]|"")+)" and "((?:[^"]|"")+)"[.!?]?$/iu
const clarify='No unique previously verified financial field recipe matches these tables. Specify both amount fields, currency and both currency fields.'
const numeric=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d+,\d+\))$/iu
const text=/^(?:VARCHAR|TEXT|STRING)$/iu
const reserved=/^(?:current_catalog|current_schema|current_database|current_user|session_user|user|current_role|current_date|current_time|current_timestamp|localtimestamp|localtime|__row)$/iu
const canon=v=>v.trim().replace(/\s+/gu,' ').toLowerCase()
const quote=v=>'"'+v.replaceAll('"','""')+'"'
const unquote=v=>v.replaceAll('""','"')
function check(ok){if(!ok)throw Error('Control equivalence verification failed')}
function resolve(table,label){
  const matches=table.columns.filter(v=>canon(v.name)===canon(label))
  return matches.length===1&&!reserved.test(canon(label))&&matches[0].name.length<=128&&!/[\p{C}]/u.test(matches[0].name)?matches[0]:undefined
}
function numberField(table,column){
  return numeric.test(column.type)&&!(/^DECIMAL/iu.test(column.type)&&table.warnings.some(v=>/source rounding may apply/iu.test(v)))
}
function available(table,key,label,role){
  const column=resolve(table,label)
  if(!column)return
  if(role===0?numberField(table,column)&&column.name!==key:text.test(column.type))return column.name
}

// Independent ordinary adaptive control. The native monetary oracle is the
// exact conventional first-moment control. This extension learns complete
// equality groups from its own independent scans of the same authorized data.
// The prior-labels ablation keeps the same successful authored instructions
// but has no equality expansion. The fixed ablation does not retain roles.
export function equivalenceControl(input,mode,memory){
  let catalog,proof
  const native=input.request
  const control=affineControl({...input,request:async message=>{
    const answer=await native(message)
    if(message.op==='inspect')catalog=answer
    return answer
  }},true)
  const retaining=mode!=='fixed'&&input.policy!=='off'

  async function measure(recipe){
    const result={amounts:[[recipe.amounts[0]],[recipe.amounts[1]]],currencies:[[recipe.currencies[0]],[recipe.currencies[1]]]}
    const tables=catalog.tables
    const supported=tables.map(table=>table.columns.filter(v=>resolve(table,v.name)===v&&(numberField(table,v)||text.test(v.type))))
    if(supported.some(columns=>columns.length>8))return
    await native({op:'list'})
    for(const [side,table] of tables.entries()){
      const key=side?proof.right.key:proof.left.key
      const targets=[recipe.amounts[side],recipe.currencies[side]].map(v=>resolve(table,v))
      check(targets.every(Boolean))
      const comparisons=[]
      for(const [role,target] of targets.entries())for(const candidate of supported[side])
        if(candidate!==target&&candidate.name!==key&&candidate.type===target.type)comparisons.push({role,target,candidate})
      if(!comparisons.length)continue
      const labels=['population',...comparisons.map((_,i)=>'e'+i)]
      const terms=['count(*)',...comparisons.map(({target,candidate})=>`sum(CASE WHEN ${quote(target.name)} = ${quote(candidate.name)} THEN 1 ELSE 0 END)`)]
      const sql=`SELECT ${terms.map((term,i)=>`${term} AS ${labels[i]}`).join(', ')} FROM ${table.id}`
      const plan={kind:'investigate',format:'none',table:table.id,tables:[table.id],join:'',left:'',right:'',filters:[],group:[],metrics:[],descending:false,limit:0,sort:'',terms:'',explain:false,program:'',sql}
      const d=await native({op:'query',plan,threads:2,batch:32768,passages:8})
      check(d.version===input.version&&d.complete&&!d.limited&&!d.approximate&&!d.fallback&&!d.citations.length&&d.plan.sql===sql&&d.sql&&
        JSON.stringify(d.columns)===JSON.stringify(labels)&&d.rows.length===1&&d.rows[0].length===labels.length&&d.total==='1'&&d.matched==='1'&&
        d.counts?.length===1&&d.counts[0].id===table.id&&d.counts[0].rows===proof.population&&d.sources.length===1&&d.sources[0]===table.name)
      const [n,...counts]=d.rows[0]
      check(n===proof.population&&counts.every(v=>typeof v==='string'&&/^(?:0|[1-9]\d*)$/u.test(v)&&BigInt(v)<=BigInt(n)))
      for(const [i,{role,candidate}] of comparisons.entries())if(counts[i]===n)
        (role?result.currencies:result.amounts)[side].push(candidate.name)
    }
    await native({op:'list'})
    return result
  }

  return async question=>{
    memory.turn=(memory.turn??0)+1
    memory.recipes=memory.recipes.filter(v=>v.age+64>=memory.turn)
    if(input.policy==='off')memory.recipes=[]
    const learning=teach.test(question),requested=shorthand.exec(question)
    let effective=question.replace(teach,''),selected
    if(requested){
      if(!proof)return {content:'No verified current key or explicit authored amount and currency.'}
      const matches=new Map()
      const tables=catalog.tables,keys=[proof.left.key,proof.right.key]
      for(const recipe of retaining?memory.recipes.slice().reverse():[]){
        if(recipe.policy!==input.policy)continue
        const source=requested[1]&&recipe.equivalences?recipe.equivalences:{amounts:recipe.amounts.map(v=>[v]),currencies:recipe.currencies.map(v=>[v])}
        const current=[source.amounts,source.currencies].map((groups,role)=>groups.map((names,side)=>[...new Set(names.map(v=>available(tables[side],keys[side],v,role)).filter(Boolean))]))
        const options=current.flat()
        if(options.some(v=>!v.length))continue
        if(options.some(v=>v.length>1))return {content:clarify}
        const [amounts,currencies]=current.map(groups=>groups.map(v=>v[0]))
        const choice={amounts,currencies,iso:recipe.iso}
        const signature=JSON.stringify(choice)
        if(!matches.has(signature))matches.set(signature,{...choice,age:recipe.age,
          usedEquivalentFields:amounts.some((v,i)=>canon(v)!==canon(recipe.amounts[i]))||currencies.some((v,i)=>canon(v)!==canon(recipe.currencies[i]))})
      }
      if(matches.size!==1)return {content:clarify}
      selected=[...matches.values()][0]
      effective=`Reconcile ${quote(selected.amounts[0])} with ${quote(selected.amounts[1])} using the discovered key in ${selected.iso} minor units; currency fields ${quote(selected.currencies[0])} and ${quote(selected.currencies[1])}`
    }
    const answer=await control(effective),found=answer.data?.verification?.relation
    if(discovery.test(effective))proof=found
    const match=explicit.exec(effective)
    if(match&&found?.reconciliation){
      proof=found
      const recipe={amounts:[match[1],match[2]].map((v,i)=>resolve(catalog.tables[i],unquote(v)).name),
        currencies:[match[4],match[5]].map((v,i)=>resolve(catalog.tables[i],unquote(v)).name),iso:match[3].toUpperCase(),policy:input.policy,age:memory.turn}
      Object.assign(found.reconciliation,{leftAmount:recipe.amounts[0],rightAmount:recipe.amounts[1],leftCurrency:recipe.currencies[0],rightCurrency:recipe.currencies[1]})
      if(selected){
        found.reconciliation.learnedFieldsFrom='ordinary verified authorized recipe'
        if(selected.usedEquivalentFields)found.reconciliation.usedEquivalentFields=true
      }else if(retaining){
        try{
          if(learning&&mode==='adaptive'){
            recipe.equivalences=await measure(recipe)
            if(recipe.equivalences)found.reconciliation.fieldEquivalences=recipe.equivalences
          }
          memory.recipes.push(recipe)
        }catch(e){
          proof=undefined
          return {content:'Exact equivalence evidence withheld: '+e.message}
        }
      }
    }else if(!found)proof=undefined
    return answer
  }
}
