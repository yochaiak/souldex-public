import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'
import {documentLanguage} from '../src/chat/language.ts'

// Inspect the final author prompt through the real agent boundary. All
// model and document operations use scripted, in-memory receipts.
const compiler=await rolldown({platform:'node',input:'src/chat/agent.ts',plugins:[{
  name:'writing-language',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.request(op,message)'}
}]})
const bundle=await compiler.generate({format:'es'})
await compiler.close()
const {execute}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))

const source={title:'Yield',body:'The measurements are provisional.\n\n| Lot | Rate |\n|---|---|\n| B4 | -1.5% |'}
const translated={title:'תפוקה',body:'המדידות ראשוניות.\n\n| אצווה | שיעור |\n|---|---|\n| B4 | -1.5% |'}
const markdown=doc=>'# '+doc.title+'\n\n'+doc.body

function revise(t,initial,request,replies){
  const prompts=[],files=[]
  globalThis.request=async(op,m)=>{
    if(op==='infer'){
      if(m.purpose==='route')return {type:'done',text:JSON.stringify({action:'revise'})}
      assert.equal(m.purpose,'writing')
      prompts.push(m.messages)
      assert.ok(replies.length)
      return {type:'done',text:markdown(replies.shift()),inputTokens:6,outputTokens:8}
    }
    assert.equal(op,'studio')
    if(m.op==='write_document'){
      files.push(m)
      return {name:'draft.'+m.format,bytes:540,hash:'a'.repeat(64)}
    }
    assert.equal(m.op,'verify_document')
    return {matches:true}
  }
  t.after(()=>{delete globalThis.request})
  const writing={...initial,id:'v1',owner:'c',format:'pdf'}
  const messages=[
    {role:'user',content:'Earlier language instructions for the original file.'},
    {role:'assistant',content:'Done',state:'done',writing},
    {role:'user',content:request,inputWriting:'v1',mode:'auto'}
  ]
  const c={id:'c',versions:[],writingId:'v1',messages,model:'local'}
  const work=execute(c,'en',{phase(){},signal:new AbortController().signal})
  return {work,prompts,files}
}

test('a document can switch languages independently of an English chat and change file format',async t=>{
  const {work,prompts,files}=revise(t,source,'Prepare a Hebrew Word copy of this memo. Do not change any numbers.',[translated])
  const result=await work
  assert.equal(prompts.length,1)
  assert.match(prompts[0][0].content,/document language is Hebrew/)
  assert.doesNotMatch(JSON.stringify(prompts),/English only|Earlier language instructions/)
  assert.equal(result.content,'The revised document is ready.')
  assert.equal(result.writing.parent,'v1')
  assert.equal(result.writing.format,'docx')
  assert.equal(result.writing.body,translated.body)
  assert.deepEqual(files[0].blocks.at(-1).rows[1],['B4','-1.5%'])
})

test('a wrong-language answer receives one targeted retry before a verified copy',async t=>{
  const {work,prompts,files}=revise(t,translated,'תרגם את המסמך לאנגלית ושמור כקובץ Word',[translated,source])
  const result=await work
  assert.equal(prompts.length,2)
  assert.match(prompts[1][0].content,/document language is English.*missed the translation/)
  assert.doesNotMatch(JSON.stringify(prompts),/Hebrew only|Earlier language instructions/)
  assert.equal(result.writing.title,source.title)
  assert.equal(files.length,1)
  assert.equal(result.outputTokens,16)
  assert.match(result.content,/הגרסה המעודכנת/)
})

test('a request to translate never publishes an untranslated or numerically corrupted format conversion',async t=>{
  const changed={...translated,body:translated.body.replace('-1.5%','1.5%')}
  const {work,prompts,files}=revise(t,source,'Translate the memo into Hebrew and save as DOCX.',[source,changed])
  await assert.rejects(work,/writing_table_changed/)
  assert.equal(prompts.length,2)
  assert.deepEqual(files,[])
})

test('other document languages, multilingual output and quoted language examples are not forced into a chat locale',async t=>{
  for(const text of ['Translate an English version into French','Write in Hebrew and English',
    'Keep the label "in English" as written','Please avoid saying \x60in Hebrew\x60'])
    assert.equal(documentLanguage(text).target,undefined)
  const fr={title:'Rendement',body:'Mesures provisoires.\n\n| Lot | Taux |\n|---|---|\n| B4 | -1.5% |'}
  const {work,prompts}=revise(t,source,'Translate this into French.',[fr])
  assert.equal((await work).writing.body,fr.body)
  assert.doesNotMatch(prompts[0][0].content,/English only|Hebrew only|document language is/)
})
