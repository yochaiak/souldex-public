import {compact,expand} from './journal'
import { studio } from './tools'
import type { Conversation } from './kinds'

// Each commit in one window consumes the previous SQLite revision. Never
// overwrite changes from another window after a stale background save.
const revisions=new Map<string,number>()
let writes=Promise.resolve()
function serial<T>(action:()=>Promise<T>){
  const result=writes.then(action)
  writes=result.then(()=>{},()=>{})
  return result
}
export const settledSaves=()=>writes
export async function history(){
  const items=(await studio<unknown[]>({op:'list'})).map(expand)
  for(const c of items){
    revisions.set(c.id,c.rev??0)
    for(const m of c.messages) if(m.state==='streaming')m.state='stopped'
  }
  return items.sort((a,b)=>b.updated-a.updated)
}
export function save(chat:Conversation){
  return serial(async()=>{
    const result=await studio<{rev:number}>({op:'save',id:chat.id,rev:revisions.get(chat.id)??0,chat:compact(chat)})
    revisions.set(chat.id,result.rev)
  })
}
export function remove(id:string){
  return serial(async()=>{
    await studio({op:'delete',id,rev:revisions.get(id)})
    revisions.delete(id)
  })
}
