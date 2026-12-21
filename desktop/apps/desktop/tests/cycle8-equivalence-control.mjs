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
function check(ok){if(!ok)throw Error('Conventional field verification failed')}
function resolve(table,label){
  const matches=table.columns.filter(v=>canon(v.name)===canon(label))
  return matches.length===1&&!reserved.test(canon(label))&&matches[0].name.length<=128&&!/[\p{C}]/u.test(matches[0].name)?matches[0]:undefined
}
function numberField(table,column){
  return numeric.test(column.type)&&!(/^DECIMAL/iu.test(column.type)&&table.warnings.some(v=>/source rounding may apply/iu.test(v)))
}
function present(table,label){return table.columns.some(c=>canon(c.name)===canon(label))}
const groupsFrom=(amounts,currencies)=>[...amounts.map(v=>[v]),...currencies.map(v=>[v])]

// Independent ordinary adaptive control. It computes the union of candidates
// across fully applicable recipes and requires one prior recipe whose current
// groups exactly cover the union. Conditional count aggregates are attached
// to the ordinary monetary source totals using SUM of indicator terms.
export function revalidationControl(input,memory,reuseFacts=false){
  let catalog,proof
  const facts=new Map()
  const unordered=(side,a,b)=>JSON.stringify([side,a<b?a:b,a<b?b:a])
  function findPath(side,start,end){
    const adjacent=new Map()
    for(const edge of facts.values())if(edge.side===side){
      for(const [a,b] of [[edge.field,edge.candidate],[edge.candidate,edge.field]]){
        if(!adjacent.has(a))adjacent.set(a,[])
        adjacent.get(a).push([b,edge])
      }
    }
    const parent=new Map([[start,null]]),queue=[start]
    for(const node of queue){
      if(node===end){
        const witnesses=[]
        for(let cursor=end;cursor!==start;){const [prior,edge]=parent.get(cursor);witnesses.unshift(edge);cursor=prior}
        return witnesses
      }
      for(const [adjacentNode,edge] of adjacent.get(node)??[])if(!parent.has(adjacentNode)){parent.set(adjacentNode,[node,edge]);queue.push(adjacentNode)}
    }
  }
  const native=input.request
  const control=affineControl({...input,request:async message=>{
    const answer=await native(message)
    if(message.op==='inspect')catalog=answer
    return answer
  }},true)
  const retaining=input.policy!=='off'
  const keys=()=>[proof.left.key,proof.right.key]
  function select(authorizeEquivalents){
    const matches=[]
    for(const recipe of retaining?memory.recipes.slice().reverse():[]){
      if(recipe.policy!==input.policy)continue
      const source=authorizeEquivalents&&recipe.equivalences?[...recipe.equivalences.amounts,...recipe.equivalences.currencies]:
        groupsFrom(recipe.amounts,recipe.currencies)
      const available=source.map((group,i)=>{
        const table=catalog.tables[i%2],key=keys()[i%2]
        const named=group.filter(v=>present(table,v))
        const fields=named.map(v=>resolve(table,v))
        const valid=fields.filter(v=>v&&(i<2?numberField(table,v)&&v.name!==key:text.test(v.type)&&(!authorizeEquivalents||v.name!==key)))
        return {named:named.length,invalid:named.length!==valid.length,fields:[...new Set(valid)]}
      })
      if(authorizeEquivalents&&available.every(v=>v.named)&&available.some(v=>v.invalid))return
      if(available.some(v=>!v.fields.length))continue
      const columns=available.map(v=>v.fields)
      if(columns.some(group=>new Set(group.map(v=>v.type)).size!==1))return
      const names=columns.map(group=>group.map(v=>v.name))
      matches.push({recipe,names})
    }
    if(!matches.length||new Set(matches.map(v=>v.recipe.iso)).size!==1)return
    const union=Array.from({length:4},(_,i)=>new Set(matches.flatMap(v=>v.names[i])))
    const choice=matches.find(v=>v.names.every((group,i)=>group.length===union[i].size&&group.every(name=>union[i].has(name))))
    if(!choice)return
    const [la,ra,lc,rc]=choice.names
    const amounts=[la[0],ra[0]],currencies=[lc[0],rc[0]],iso=choice.recipe.iso
    const equivalents=choice.names.some(v=>v.length>1)
    const comparisons=[[la,lc],[ra,rc]].map(groups=>groups.flatMap(([field,...others],role)=>others.map(candidate=>({field,candidate,role}))))
    return {amounts,currencies,iso,proof:equivalents?{amounts:[la,ra],currencies:[lc,rc]}:undefined,comparisons,
      usedEquivalentFields:equivalents||amounts.some((v,i)=>canon(v)!==canon(choice.recipe.amounts[i]))||
        currencies.some((v,i)=>canon(v)!==canon(choice.recipe.currencies[i]))}
  }
  function teachingComparisons(recipe){
    const supported=catalog.tables.map(table=>table.columns.filter(v=>resolve(table,v.name)===v&&(numberField(table,v)||text.test(v.type))))
    if(supported.some(columns=>columns.length>8))return
    return supported.map((columns,side)=>{
      const table=catalog.tables[side],fields=[recipe.amounts[side],recipe.currencies[side]].map(v=>resolve(table,v))
      check(fields.every(Boolean))
      return fields.flatMap((field,role)=>columns.filter(v=>v!==field&&v.name!==keys()[side]&&v.type===field.type)
        .map(v=>({field:field.name,candidate:v.name,role})))
    })
  }
  return async (question,turnId)=>{
    if(discovery.test(question)||!retaining)facts.clear()
    memory.turn=(memory.turn??0)+1
    memory.recipes=memory.recipes.filter(v=>v.age+64>=memory.turn)
    if(!retaining)memory.recipes=[]
    const learning=teach.test(question),requested=shorthand.exec(question)
    let effective=question.replace(teach,''),selected,recipe,comparisons
    if(requested){
      if(!proof)return {content:'No verified current key or explicit authored amount and currency.'}
      selected=select(!!requested[1])
      if(!selected)return {content:clarify}
      effective=`Reconcile ${quote(selected.amounts[0])} with ${quote(selected.amounts[1])} using the discovered key in ${selected.iso} minor units; currency fields ${quote(selected.currencies[0])} and ${quote(selected.currencies[1])}`
      comparisons=selected.comparisons
    }
    const match=explicit.exec(effective)
    if(match&&proof){
      const amounts=[match[1],match[2]].map((v,i)=>resolve(catalog.tables[i],unquote(v))?.name)
      const currencies=[match[4],match[5]].map((v,i)=>resolve(catalog.tables[i],unquote(v))?.name)
      if(amounts.every(Boolean)&&currencies.every(Boolean)){
        recipe={amounts,currencies,iso:match[3].toUpperCase(),policy:input.policy,age:memory.turn}
        if(!selected&&learning&&retaining)comparisons=teachingComparisons(recipe)
      }
    }
    const desired=comparisons??[[],[]],used=new Map(),recognized=new Set()
    function witness(side,field,candidate,path){
      if(path.length)used.set(unordered(side,field,candidate),{side,field,candidate,witnesses:path})
    }
    const pending=reuseFacts?desired.map((pairs,side)=>pairs.filter(pair=>{
      const path=findPath(side,pair.field,pair.candidate)
      if(!path)return true
      recognized.add(pair);witness(side,pair.field,pair.candidate,path)
      return false
    })):desired
    const extra=comparisons||reuseFacts?{comparisons:pending,requireAll:!!selected,results:[[],[]]}:undefined
    if(reuseFacts)Object.assign(extra,{turnId,reusedTotals:[],findTotal:(requested,keys)=>{
      const [side,amount,currencyField,iso]=JSON.parse(requested)
      for(const key of keys){
        const [i,a,c,currency]=JSON.parse(key)
        if(side!==i||iso!==currency)continue
        const amountPath=findPath(side,amount,a),currencyPath=findPath(side,currencyField,c)
        if(!amountPath||!currencyPath)continue
        witness(side,amount,a,amountPath);witness(side,currencyField,c,currencyPath)
        return key
      }
    }})
    const answer=await control(effective,extra),found=answer.data?.verification?.relation
    if(discovery.test(effective))proof=found
    if(match&&found?.reconciliation&&recipe){
      proof=found
      Object.assign(found.reconciliation,{leftAmount:recipe.amounts[0],rightAmount:recipe.amounts[1],leftCurrency:recipe.currencies[0],rightCurrency:recipe.currencies[1]})
      if(reuseFacts){
        for(const [side,pairs] of pending.entries())for(const [i,pair] of pairs.entries())if(extra.results[side][i]){
          const key=unordered(side,pair.field,pair.candidate)
          facts.delete(key);facts.set(key,{side,field:pair.field,candidate:pair.candidate,fromTurn:turnId})
          recognized.add(pair)
        }
        while(facts.size>56)facts.delete(facts.keys().next().value)
        if(used.size)found.reconciliation.reusedFieldEqualities=[...used.values()]
        if(extra.reusedTotals.length)found.reconciliation.reusedTotals=extra.reusedTotals
      }
      if(selected){
        found.reconciliation.learnedFieldsFrom='ordinary verified authorized recipe'
        if(selected.usedEquivalentFields)found.reconciliation.usedEquivalentFields=true
        if(selected.proof)found.reconciliation.revalidatedFieldEquivalences=selected.proof
      }else if(retaining){
        if(learning&&extra){
          const result={amounts:[[recipe.amounts[0]],[recipe.amounts[1]]],currencies:[[recipe.currencies[0]],[recipe.currencies[1]]]}
          for(const [side,checks] of desired.entries())for(const [i,check] of checks.entries())
            if(reuseFacts?recognized.has(check):extra.results[side][i])(check.role?result.currencies:result.amounts)[side].push(check.candidate)
          recipe.equivalences=result
          found.reconciliation.fieldEquivalences=result
        }
        memory.recipes.push(recipe)
      }
    }else if(!found&&answer.content!==clarify){proof=undefined;facts.clear()}
    return answer
  }
}
