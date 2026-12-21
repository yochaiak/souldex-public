import {invoke} from '@tauri-apps/api/core'
import type {Conversation, Decision, Observation, Scope, State, Version} from './kinds'
import {digest, verifyFiles} from './tools'

export const current=(c:Conversation)=>c.versions.find(v=>v.id===c.selected)
const protocol='weak.local.contact/1/edit-scope/1'
export const layer='web-edit/1'
export const changedSince=(v:Version)=>v.layer!==layer||!!v.learned?.some(s=>s.version!==protocol)

// The ledger is derived solely from successful version commits and their
// browser receipts. A rollback follows parent links, never creation order.
export function lineage(c:Conversation,base=current(c)) {
  const versions:Version[]=[]
  let v=base
  while(v && versions.length<8 && v.created>(c.cutoff??0) && v.owner===c.id && v.model===c.model){
    if(versions.includes(v)) break
    versions.unshift(v)
    if(!v.parent)break
    const parentId:string=v.parent
    v=c.versions.find(item=>item.id===parentId)
  }
  return versions
}
export async function nativeState(observations:Observation[],scope:Scope):Promise<State>{
  const state=await invoke<State&{ok:boolean}>('soul_state',{observation:{scope,observations:observations.slice(-16)}})
  if(!state.ok||state.version!==protocol||state.state?.scope!==scope||typeof state.active!=='boolean') throw Error('soul_unavailable')
  return state
}
export async function decide(c:Conversation,scope:Scope):Promise<{decision:Decision,history:Observation[]}>{
  const mode=c.policy??'off'
  const decision:Decision={mode,scope,route:'structure',ordinary:false,reason:'default',attempts:0}
  const history:Observation[]=[]
  const base=current(c)
  if(!base)return {decision,history}
  if(!base.hash||base.hash!==await digest(base.files)||!await verifyFiles(base,c.id))throw Error('project_stale')
  if(mode==='off'||scope==='structure')return {decision,history}
  const logic=mode==='auto'&&scope==='logic'
  const control=base.browser?.button
  const scripts=new Set<string>()
  if(logic&&(!control||!base.browser?.changed||!base.files['app.js']?.trim()))return {decision,history}
  for(const v of lineage(c).reverse()){
    if(changedSince(v)||(v!==base&&(!v.hash||await digest(v.files)!==v.hash||!await verifyFiles(v,c.id))))break
    if(mode==='auto'&&(!v.browser||!v.evidence?.some(o=>o.scope===scope)))break
    if(logic){
      // A repeated render of unchanged JavaScript is not another script
      // revision. Require a consistent observed control across this chain.
      if(v.browser?.button!==control||v.evidence?.filter(o=>o.scope==='logic').length!==1)break
      if(!v.blocked?.logic&&v.evidence?.some(o=>o.scope==='logic'&&o.ok)){
        if(!v.browser?.changed||!v.files['app.js']?.trim())break
        if(scripts.has(v.files['app.js']))continue
        scripts.add(v.files['app.js'])
      }
    }
    const events=(v.evidence??[]).map(o=>v.blocked?.[o.scope]?{...o,ok:false}:o)
    history.unshift(...events)
  }
  const same=history.filter(o=>o.scope===scope)
  decision.ordinary=same.at(-1)?.ok===true
  if(!same.length||(mode==='auto'&&!decision.ordinary))return {decision,history}
  if(logic&&(scripts.size<2||!same.at(-2)?.ok))return {decision,history}
  if(mode==='soul'||mode==='auto'){
    try{
      decision.prior=await nativeState(history,scope)
    }catch{
      decision.reason='unavailable'
      return {decision,history}
    }
  }
  if(logic&&decision.prior?.active){
    const state=decision.prior.state
    const parts=/^([1-9]\d{0,14})(?:\/([1-9]\d{0,14}))?$/.exec(state.signal)
    // A lone scope pulse gives a 1/4 signal. Require support beyond it.
    if(!parts||4*Number(parts[1])<=Number(parts[2]??1)||state.observations!==same.length||
       state.contacts!==2*same.length)return {decision,history}
  }
  if(mode==='recent'?decision.ordinary:decision.prior?.active){
    decision.route=scope
    decision.reason=logic?'adaptive':mode==='auto'?'corroborated':mode
  }else decision.reason='withheld'
  return {decision,history}
}
export async function learn(c:Conversation,history:Observation[],evidence:Observation[]){
  if(c.policy!=='soul')return []
  const receipts:State[]=[]
  for(const scope of ['style','logic'] as const) {
    try{ receipts.push(await nativeState([...history,...evidence],scope)) } catch {return []}
  }
  return receipts
}
