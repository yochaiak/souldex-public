import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'
const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/preferences.ts',import.meta.url)),platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {pinned,preferenceAction,changePin,preferenceContext,canPin,preferenceReply,preferenceCount}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const user=content=>({role:'user',id:'original',content})
const source={id:'owner',policy:'auto',messages:[user('Remember that I prefer brief summaries.')]}
const other={id:'target',policy:'auto',messages:[user('Describe a typical working day.')]}
test('memory requires a clean authored request and explicit provenance',()=>{
  assert.equal(preferenceAction(source.messages[0]),'save')
  assert.equal(preferenceAction(user('תזכור שאני מעדיפה הסברים קצרים')),'save')
  assert.equal(preferenceAction(user('זכור לשיחות הבאות שאני אוהב תשובות קצרות')),'save')
  assert.equal(preferenceAction(user('Do you remember that I prefer tables?')),undefined)
  assert.equal(preferenceAction(user('What do you remember about me?')),'list')
  assert.equal(preferenceAction(user('Remember for future chats: my password is sensitive')),'reject')
  assert.equal(preferenceAction(user('Remember for future chats: test@example.test')),'reject')
  assert(!canPin({...user('Remember that I prefer tables.'),attachments:[{name:'doc'}]}))
  assert(!canPin({...user('Remember that I prefer tables.'),role:'assistant'}))
  assert.deepEqual(pinned([source]),[])
  const saved=changePin(source,'original',true)
  const notes=pinned([saved])
  assert.deepEqual(notes.map(p=>p.text),['I prefer brief summaries.'])
  assert.deepEqual(pinned([{...saved,id:'alien'},{...saved,origin:'branch'}]),[])
  assert.match(preferenceReply(saved,[],false),/I saved/)
  assert(!preferenceReply({...other,messages:[user('What do you remember about me?')]},notes,false).includes('brief summaries'))
  assert.match(preferenceContext(notes,other),/brief summaries/)
  for(const c of [source,{...other,policy:'off'},{...other,origin:'fork'},{...other,selected:'project'},
    {...other,writingId:'writing'},{...other,messages:[{...user('Read notes'),attachments:[{}]}]}]){
    assert.equal(preferenceContext(notes,c),'')
  }
  const removed=changePin(saved,'original',false)
  assert.equal(removed.messages[0].content,source.messages[0].content)
  assert.deepEqual(pinned([removed]),[])
})

test('conversation-scoped preferences stay in the owning conversation, including project chat',()=>{
  const global=changePin(source,'original',true)
  const note=user('Remember for this project that I prefer detailed implementation notes.')
  assert.equal(preferenceAction(note),'save')
  assert.equal(preferenceAction(user('תזכור לפרויקט הזה שאני מעדיף תשובות קצרות')),'save')
  assert.equal(preferenceAction(user('Remember for this chat: my password is sensitive')),'reject')
  const local=changePin({id:'project',policy:'auto',messages:[note]},'original',true)
  const notes=pinned([global,local],local.id)
  assert.equal(preferenceCount(notes,note),1)
  assert.equal(preferenceCount(notes,source.messages[0]),1)
  assert.deepEqual(pinned([global,local],other.id).map(x=>x.owner),[global.id])
  assert.deepEqual(pinned([global,local]).map(x=>x.owner),[global.id])
  const current={...local,messages:[...local.messages,user('Explain the current design.') ]}
  assert.match(preferenceReply(local,notes,false),/this conversation/)
  const context=preferenceContext(notes,current)
  assert.match(context,/"conversation":\["I prefer detailed implementation notes\."\]/)
  assert.match(context,/"acrossChats":\["I prefer brief summaries\."\]/)
  assert.match(context,/take precedence over across-chat/)
  const selected=preferenceContext(notes,{...current,selected:'implementation'})
  assert.match(selected,/detailed implementation notes/)
  assert.doesNotMatch(selected,/brief summaries/)
  assert.doesNotMatch(preferenceContext(notes,other),/detailed implementation notes/)
  for(const c of [{...current,policy:'off'},{...current,origin:'fork'},
    {...current,messages:[{...user('Analyze this'),datasets:[{}]}]},
    {...current,messages:[{...user('Read this'),attachments:[{}]}]}])assert.equal(preferenceContext(notes,c),'')
  assert.equal(pinned([global,changePin(local,'original',false)],local.id).length,1)
})
