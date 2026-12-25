import {earlierText,namesDocument} from './chatText'
import {unquoted} from './correctionRequest'
import type {Attachment, Conversation} from './kinds'
import {digest, verifyFiles} from './tools'
import {commonForms} from './hebrewForms.ts'
import {documentVersions,selectedWriting,verifyWriting} from './writingRun'

// Match the whole user turn only. Explanations, questions, quoted examples,
// composite requests and attachment contents don't authorize navigation.
const lastEdit=/^(?:undo|(?:undo|revert|roll back) (?:(?:the |my |your )?(?:last|latest|most recent|previous) (?:change|edit|revision)|that (?:change|edit))|(?:restore|go back to|return to|revert to|roll back to) (?:the )?previous version)$/i
const previousVersion=/^(?:(?:ת?בטל[יו]?)(?: לי)? (?:את )?(?:השינוי האחרון|העריכה האחרונה)|(?:תחזור|תחזרי|תחזרו|חזור|חזרי|חזרו|תחזיר[יו]?|החזר[יו]?)(?: לי)? (?:לגרסה|לגירסה) הקודמת|(?:ת?שחזר[יו]?|תחזיר[יו]?|החזר[יו]?)(?: לי)? (?:את )?הגי?רסה הקודמת)$/u

// With a selected document, these can only mean one of its saved versions.
const version='(?:version|draft|text|letter|document|one)',hebrewVersion='(?:גי?רסה|טיוטה|טקסט|נוסח|מכתב|מסמך)'
const earlierDraft=new RegExp('^(?:(?:undo|revert) (?:that|this|it)|go back|(?:show|give|open|restore|bring back|go back to|return to|revert to|i (?:liked|like|preferred|prefer)) (?:me )?(?:the )?(?:previous|earlier|older|old|original|first) '+version+'(?: (?:better|more|again|instead))?|'+
  '(?:the )?(?:previous|earlier|older|old|original|first) '+version+' (?:was|is|sounded|looked) (?:much |a lot )?better|'+
  'ת?בטל[יו]? (?:את )?(?:זה|השינוי(?: הזה)?)|(?:תחזור|תחזרי|תחזרו|חזור|חזרי|תחזיר[יו]?|החזר[יו]?|ת?שחזר[יו]?|הראה|הראי|תראה|תראי|הצג|הציגי|תציג|תציגי|פתח|פתחי|תפתח|תפתחי|העדפתי|אהבתי יותר)(?: לי)?(?: את)? [הל]'+hebrewVersion+' (?:הקודמ(?:ת)?|הקודם|המקורי(?:ת)?|הראשו(?:ן|נה))|'+
  'ה'+hebrewVersion+' (?:הקודמת|הקודם|המקורי(?:ת)?|הראשו(?:ן|נה)) (?:היה|הייתה|היתה) (?:הרבה )?(?:טוב|טובה|יפה|מוצלח|מוצלחת) יותר)$','iu')
const firstDraft=/\b(?:original|first)\b|(?<![א-ת])ה(?:מקורית?|ראשון|ראשונה)(?![א-ת])/iu
// "Cancel" right after a change means this change. After a question it means the question.
const bareUndo=/^(?:back|revert|restore|cancel(?: that| it)?|take (?:that|it) back|ת?בטל[יו]?|ביטול|ת?חזור|ת?חזר[יו]|חזרה|אחורה|תחזיר[יו]?|החזר[יו]?)$/iu
const justChanged=(c:Conversation)=>{const id=c.writingId;return !!id&&c.messages.at(c.messages.at(-1)?.role==='user'?-2:-1)?.writing?.id===id}
const commandOf=(content:string)=>commonForms(unquoted(content).trim().replace(/[.!]+$/u,'').replace(/\s+/gu,' ')
  .replace(/^(?:please|בבקשה),? /iu,'').replace(/,? (?:please|בבקשה)$/iu,''))

export function canUndo(c:Conversation|undefined,content:string,attachments:Attachment[]){
  const draft=c&&selectedWriting(c)
  if(!c||(c.writingId?!draft:!c.selected)||attachments.length||content.trim().length>160)return false
  const command=commandOf(content)
  return (lastEdit.test(command)||previousVersion.test(command)||!!draft&&(earlierDraft.test(command)||bareUndo.test(command)&&!!draft.parent&&justChanged(c)))&&textBefore(c,content)===undefined
}
/** The text in the chat as it was before its last change, when this is what "undo" means and not the document next to it. */
export function textBefore(c:Conversation,content:string,attachments:Attachment[]=[]):string|undefined{
  const command=commandOf(content),{messages}=c
  if(c.project||attachments.length||content.trim().length>160||selectedWriting(c)&&namesDocument.test(content)||
    !lastEdit.test(command)&&!previousVersion.test(command)&&!earlierDraft.test(command))return
  let at=earlierText(messages,messages.length-(messages.at(-1)?.role==='user'?2:1))
  for(let next=at;next!==undefined&&firstDraft.test(command);next=earlierText(messages,next))at=next
  return at===undefined?undefined:messages[at].content
}

// Every version of a document has its own file. Going back selects the earlier
// one after checking that file, and leaves the newer version in the list.
export async function undoWriting(c:Conversation,content:string,signal:AbortSignal){
  signal.throwIfAborted()
  const current=selectedWriting(c)
  if(!current)throw Error('undo_unavailable')
  if(!current.parent)return
  const versions=documentVersions(c.messages,current)
  let earlier=versions.find(v=>v.id===current.parent)
  if(!earlier)throw Error('undo_unavailable')
  for(let i=versions.length;i>0&&firstDraft.test(commandOf(content));i--)
    earlier=versions.find(v=>v.id===earlier!.parent)??earlier
  if(!await verifyWriting(earlier,signal))throw Error('undo_unavailable')
  return {id:earlier.id,number:versions.indexOf(earlier)+1}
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
