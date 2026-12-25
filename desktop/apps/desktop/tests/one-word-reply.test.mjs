import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

const compiler=await rolldown({platform:'node',input:'reply-test',plugins:[{
  name:'reply-test',
  resolveId(id){if(id==='reply-test'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0reply-test')return ['agent','orchestration','runtime'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{}; export const invoke=(...args)=>globalThis.replyTestInvoke(...args)'
  }
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {execute,orchestrate,Runtime}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=one-word-reply.bundle.mjs').toString('base64'))

const inventory={platform:'fixture',version:'1',tools:{localChat:true,project:true,preview:true}}
const abort=()=>new AbortController().signal
const message=(content,extra={})=>({id:'request',role:'user',mode:'auto',localOnly:true,content,...extra})
const conversation=(messages)=>({id:'owner',model:'fixture',policy:'off',versions:[],messages})

function installModel(t,reply,tool='project',format='none'){
  const calls=[]
  globalThis.isTauri=true
  globalThis.replyTestInvoke=async (name,{message:m})=>{
    if(name==='studio'&&m.op==='capabilities')return inventory
    if(name==='studio'&&m.op==='permissions')return {mode:'auto',isolated:true}
    if(name==='infer'&&m.op==='models')return {models:['fixture']}
    assert.equal(name,'infer','Unexpected '+name+' '+m.op+' after '+calls.map(call=>call.purpose).join(', '))
    assert.equal(m.op,'generate')
    calls.push(m)
    const text=m.purpose==='orchestrate'?JSON.stringify({steps:[tool].flat().map(tool=>({tool,argument:''})),format,scope:'structure'}):reply()
    return {type:'done',text,inputTokens:13,outputTokens:1}
  }
  t.after(()=>{delete globalThis.replyTestInvoke;delete globalThis.isTauri})
  return calls
}

test('standalone one-word instructions use the model chat path without asking the action planner',async t=>{
  let output
  const calls=installModel(t,()=>output)
  for(const [text,locale,project,word] of [
    ['Reply with exactly one word: READY.','en',false,'READY'],
    ['Please answer using a single word — green.','en',false,'green'],
    ['One word only.','en',false,'Okay'],
    ['השיבי במילה אחת בלבד: מוכנה.','he',false,'מוכנה'],
    ['Respond with 1 word only: Continue.','en',true,'Continue']
  ]){
    output=word
    const c=conversation([message(text)])
    if(project){
      c.project=true
      c.selected='earlier-project'
      c.versions=[{id:c.selected,owner:c.id,project:true,files:{'index.html':'<title>Existing project</title>'},checks:[]}]
      c.messages[0].inputVersion=c.selected
      c.messages.unshift({id:'build',role:'user',content:'Build the library.'},
        {id:'paused',role:'assistant',state:'stopped',model:c.model,content:'',filePlan:{files:[{path:'index.html'}]}})
    }
    calls.length=0
    const result=await execute(c,locale,{signal:abort(),phase(){},delta(){}})
    assert.deepEqual(calls.map(call=>call.purpose),['chat'],text)
    assert.ok(calls[0].messages.at(-1).content.includes(text),text)
    assert.equal(result.content,word,text)
  }
})

test('an exact literal echo has no factual caveat, while a nonmatch or genuine question retains review',async t=>{
  let output
  installModel(t,()=>output,'chat')
  const ask=async(content,modelReply,locale='he')=>{
    output=modelReply
    const streamed=[]
    const result=await execute(conversation([message(content)]),locale,{
      signal:abort(),phase(){},delta:text=>streamed.push(text)
    })
    return {result,streamed}
  }

  const hebrew='השיבי במילה אחת בלבד: שלום.'
  for(const [question,word,locale] of [[hebrew,'שלום','he'],["Reply in exactly one word: 'READY'.",'READY','en']]){
    const {result,streamed}=await ask(question,word,locale)
    assert.equal(result.content,word)
    assert.equal(result.factualAudit,undefined)
    assert.deepEqual(streamed,[word])
  }

  const extra=await ask(hebrew,'שלום. מוזיאון צליל־קשת נוסד בשנת 1851.')
  assert.ok(extra.result.factualAudit?.counts.provisional>0)
  assert.match(extra.result.content,/לא הצלחתי לאמת/)

  const factual=await ask('מתי הוקם מוזיאון צליל־קשת? השיבי במילה אחת בלבד.','1851')
  assert.ok(factual.result.factualAudit?.counts.provisional>0)
  assert.match(factual.result.content,/לא הצלחתי לאמת/)
})

test('a one-word reporting preference keeps the actual project and build requests',async()=>{
  for(const [content,tool] of [
    ['Create a local CLI for tracking library books. Reply with exactly one word: READY.','project'],
    ['Build an interactive website for a reading list. Answer in one word.','build']
  ]){
    const c=conversation([message(content)])
    const calls=[],selected=[]
    await orchestrate(new Runtime(c,{models:[c.model],native:inventory}),'en',{
      signal:abort(),nativeResume:false,counts:()=>({inputTokens:0,outputTokens:0}),phase(){},ui:en=>en,
      call:async purpose=>{
        calls.push(purpose)
        return JSON.stringify({steps:[{tool,argument:''}],scope:'structure',format:'none'})
      },
      perform:async choice=>{selected.push(choice);return {content:'Fixture outcome',inputTokens:0,outputTokens:0}}
    })
    assert.deepEqual(calls,['orchestrate'],content)
    assert.deepEqual(selected,[tool],content)
  }
})

test('a document proposed without a file format is answered in the chat unless the user asked for one',async t=>{
  let output
  const calls=installModel(t,()=>output,'writing'),options=()=>({signal:abort(),phase(){},delta(){}})
  // With a real local model each of these ended as "I couldn't finish the document".
  // A text of one's own needs no plan, so no document can be proposed for it.
  for(const [text,locale,reply,purposes=['chat']] of [
    ['What is the capital of France? One short sentence.','en','The capital of France is Paris.',['orchestrate','chat']],
    ['Write two sentences about the history of Paris.','en','Paris grew around an island in the Seine.',['orchestrate','chat']],
    ['Write a polite two-sentence email asking to move a meeting to Thursday.','en','Dear Dana, could we move our meeting to Thursday? Thank you for your flexibility.'],
    ['כתוב אימייל מנומס בשני משפטים שמבקש להעביר פגישה ליום חמישי.','he','שלום דנה, אפשר להעביר את הפגישה ליום חמישי? תודה על הגמישות.']
  ]){
    output=reply;calls.length=0
    const result=await execute(conversation([message(text)]),locale,options())
    assert.deepEqual(calls.map(call=>call.purpose),purposes,text)
    assert.ok(result.content.includes(reply),text)
    assert.equal(result.writing,undefined,text)
  }
  const draft={id:'draft',role:'assistant',state:'done',content:'Here is the letter.',writing:{id:'draft',title:'Letter',body:'The heater is broken.',format:'docx'}}
  for(const messages of [
    [message('Write a letter to my landlord about the broken heater.')],
    [message('כתוב מכתב לבעל הבית על התנור המקולקל.')],
    [{id:'first',role:'user',content:'Write a letter to my landlord.'},draft,message('Please make it a little shorter and warmer.')]
  ]){
    output='# Broken heater\n\nThe heater stopped working on Monday.';calls.length=0
    await execute(conversation(messages),'en',options()).catch(()=>{})
    assert.ok(calls.some(call=>call.purpose==='writing'),messages.at(-1).content)
    assert.ok(!calls.some(call=>call.purpose==='chat'),messages.at(-1).content)
  }
})

test('a program proposed next to a plain document is left out, and a request for software keeps it',async t=>{
  const body='# Broken heater\n\nThe heater stopped working on Monday.'
  const draft={id:'draft',role:'assistant',state:'done',content:'Here is the letter.',writing:{id:'draft',title:'Letter',body,format:'docx'}}
  const calls=installModel(t,()=>body,['project','writing'],'docx')
  const purposes=async(messages,extra={})=>{
    calls.length=0
    await execute({...conversation(messages),...extra},'en',{signal:abort(),phase(){},delta(){}}).catch(()=>{})
    return calls.map(call=>call.purpose)
  }
  // With a real local model each of these ended as "The project exceeded the local context".
  for(const messages of [
    [message('Write a short letter to my class about head lice and how to treat them.')],
    [message('צור מסמך Word עם הסבר על חרקים בגינה.')],
    [{id:'first',role:'user',content:'Write a letter to my landlord.'},draft,message('Make it a little shorter and warmer.')]
  ])assert.deepEqual(await purposes(messages),['orchestrate','writing'],messages.at(-1).content)
  // These are texts of one's own. Nothing is planned for them.
  for(const messages of [
    [message('Write a short letter to my landlord about a broken heater.')],
    [message('צור מסמך Word עם רשימת ציוד לטיול בגשם.')]
  ])assert.deepEqual(await purposes(messages),['writing'],messages.at(-1).content)
  for(const [text,extra] of [
    ['Build a habit tracker and write a report about it.'],
    ['Create a website for my bakery and write a letter that announces it.'],
    ['בנה מעקב הרגלים וכתוב עליו דוח.'],
    ['Write a letter to my landlord.',{project:true}]
  ])assert.ok(!(await purposes([message(text)],extra)).includes('writing'),text)
})
