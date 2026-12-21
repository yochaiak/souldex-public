import type {Attachment, Conversation} from './kinds'
import {digest, verifyFiles} from './tools'

// Match the whole user turn only. Explanations, questions, quoted examples,
// composite requests and attachment contents don't authorize navigation.
const lastEdit=/^(?:undo|(?:undo|revert|roll back) (?:(?:the |my |your )?(?:last|latest|most recent|previous) (?:change|edit|revision)|that (?:change|edit))|(?:restore|go back to|return to|revert to|roll back to) (?:the )?previous version)$/i
const previousVersion=/^(?:(?:ת?בטל[יו]?)(?: לי)? (?:את )?(?:השינוי האחרון|העריכה האחרונה)|(?:תחזור|תחזרי|תחזרו|חזור|חזרי|חזרו|תחזיר[יו]?|החזר[יו]?)(?: לי)? (?:לגרסה|לגירסה) הקודמת|(?:ת?שחזר[יו]?|תחזיר[יו]?|החזר[יו]?)(?: לי)? (?:את )?הגי?רסה הקודמת)$/u

export function canUndo(c:Conversation|undefined,content:string,attachments:Attachment[]){
  if(!c?.selected||c.writingId||attachments.length||content.trim().length>160)return false
  const command=content.trim().replace(/[.!]+$/u,'').replace(/\s+/gu,' ')
    .replace(/^(?:please|בבקשה),? /iu,'').replace(/,? (?:please|בבקשה)$/iu,'')
  return lastEdit.test(command)||previousVersion.test(command)
}

// Resolve by selected revision, never by recency or text similarity. Verify
// both immutable snapshots before returning an ID for a single history save.
export async function undoTarget(c:Conversation,signal:AbortSignal){
  signal.throwIfAborted()
  const {versions,selected,id}=c
  const indices=new Map(versions.map((v,i)=>[v.id,i]))
  const index=selected?indices.get(selected)??-1:-1
  const current=versions[index]
  if(!current||indices.size!==versions.length)throw Error('undo_unavailable')
  if(!current.parent)return
  // Valid snapshots only point backwards. Reject missing ancestors and cycles.
  let cursor=index
  while(versions[cursor].parent){
    const earlier=indices.get(versions[cursor].parent!)
    if(earlier===undefined||earlier>=cursor)throw Error('undo_unavailable')
    cursor=earlier
  }
  const at=indices.get(current.parent)!
  const parent=versions[at]
  if(!id||current.owner!==id||parent.owner!==id)throw Error('undo_unavailable')
  const original=c.messages.findIndex(m=>m.role==='assistant'&&!m.undo&&m.version===current.id)
  const request=c.messages[original-1]
  if(request?.role==='user'&&request.inputVersion&&request.inputVersion!==parent.id)
    throw Error('undo_unavailable')
  for(const version of [current,parent]){
    if(!version.hash||version.hash!==await digest(version.files))throw Error('project_stale')
    signal.throwIfAborted()
    if(await verifyFiles(version,id)!==true)throw Error('project_stale')
    signal.throwIfAborted()
  }
  return {id:parent.id,number:at+1}
}
