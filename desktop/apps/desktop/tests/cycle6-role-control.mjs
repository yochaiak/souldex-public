import {affineControl} from './cycle5-affine-control.mjs'

const learned=/^Reconcile using the learned fields and the discovered key[.!?]?$/iu
const discovery=/^(?:please )?(?:discover|find|identify|learn) an exact transformed key between (?:the )?(?:two selected|two|selected) tables[.!?]?$/iu
const clarify='No unique previously verified financial field recipe matches these tables. Specify both amount fields, currency and both currency fields.'
const explicit=/^(?:please )?reconcile "([^"]+)" (?:with|against) "([^"]+)" using the discovered key in ([A-Z]{3}) minor units; currency fields "([^"]+)" and "([^"]+)"[.!?]?$/iu
const numeric=/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d+,\d+\))$/iu
const text=/^(?:VARCHAR|TEXT|STRING)$/iu
const canon=v=>v.trim().replace(/\s+/gu,' ').toLowerCase()
function resolve(fields,label){
  const found=fields.filter(v=>canon(v.name)===canon(label))
  return found.length===1&&found[0].name!=='__row'&&found[0].name.length<=128&&!/[\p{C}]/u.test(found[0].name)?found[0]:undefined
}

// Independent ordinary adaptive role-template planner. It retains only the
// reviewed field names and currency, separately from current grant-bound
// evidence. Current key discovery, monetary validation and reuse are the
// strongest ordinary exact moment control from the previous research cycle.
export function roleControl(input,mode,memory){
  let catalog,proof
  const native=input.request
  const control=affineControl({...input,request:async message=>{
    const answer=await native(message)
    if(message.op==='inspect')catalog=answer
    return answer
  }},true)
  return async question=>{
    let effective=question,recipe
    if(input.policy==='off')memory.splice(0)
    if(learned.test(question)){
      if(!proof)return {content:'No verified current key or explicit authored amount and currency.'}
      const possible=new Map()
      for(const r of mode==='adaptive'&&input.policy!=='off'?memory.slice(-64):[]){
        const tables=catalog.tables
        const amount=[resolve(tables[0].columns,r.left),resolve(tables[1].columns,r.right)],
          currency=[resolve(tables[0].columns,r.lc),resolve(tables[1].columns,r.rc)]
        if(amount.some((v,i)=>!v||!numeric.test(v.type)||v.name===(i?proof.right.key:proof.left.key)||
          v.type.startsWith('DECIMAL')&&tables[i].warnings.some(w=>/source rounding may apply/iu.test(w)))||
          currency.some(v=>!v||!text.test(v.type)))continue
        const exact={left:amount[0].name,right:amount[1].name,lc:currency[0].name,rc:currency[1].name,iso:r.iso}
        possible.set(JSON.stringify(exact),exact)
      }
      if(possible.size!==1)return {content:clarify}
      recipe=[...possible.values()][0]
      effective=`Reconcile "${recipe.left}" with "${recipe.right}" using the discovered key in ${recipe.iso} minor units; currency fields "${recipe.lc}" and "${recipe.rc}"`
    }
    const answer=await control(effective),found=answer.data?.verification?.relation
    if(discovery.test(effective))proof=found
    const match=explicit.exec(effective)
    if(match&&found?.reconciliation){
      proof=found
      if(recipe)found.reconciliation.learnedFieldsFrom='ordinary verified recipe'
      else if(mode==='adaptive'&&input.policy!=='off'){
        memory.push({left:match[1],right:match[2],iso:match[3],lc:match[4],rc:match[5]})
        if(memory.length>64)memory.shift()
      }
    }else if(!found)proof=undefined
    return answer
  }
}
