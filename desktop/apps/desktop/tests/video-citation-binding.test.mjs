import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/documentContext.ts',import.meta.url)),platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {documentInputs,documentTurns,resolveSource,sourceLabel}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=video-citation-binding.mjs').toString('base64'))

const digest=text=>createHash('sha256').update(text).digest('hex')
const earlier=digest('fictional video version 1')
const replacement=digest('fictional video version 2')
const attachment=sha256=>({name:'dispatch.mp4',format:'video',bytes:25,
  text:'The sign opens the clip.\fThe dispatch board reads 64 crates.',
  videoRead:{sha256,durationMs:2000,audio:false,attempted:2,frames:[{timeMs:0},{timeMs:1000}]}})
const user=(file,id='first',content='What does frame 2 of dispatch.mp4 say?')=>
  ({id,role:'user',content,attachments:[file]})
const evidence=messages=>documentTurns(messages,documentInputs(messages),8192)
const answer=sources=>({id:'reply',role:'assistant',state:'done',content:'The board reads 64 crates. [S1]',sources})

function saved(){
  const first=user(attachment(earlier))
  const reply=answer(evidence([first]).sources)
  assert.equal(reply.sources.length,1)
  return JSON.parse(JSON.stringify([first,reply]))
}

test('a newly generated video citation keeps its file digest and exact timestamp after reopening',()=>{
  const [first,reply]=saved()
  assert.equal(reply.sources[0].videoSha256,earlier)
  assert.equal(reply.sources[0].videoTimeMs,1000)
  const reading=resolveSource([first,reply],reply,1)
  assert.equal(reading?.file,first.attachments[0])
  assert.equal(sourceLabel(reading.source,'en'),'Sampled frame · 00:01.000')
  assert.equal(sourceLabel(reading.source,'he'),'תמונה שנדגמה · 00:01.000')
})

test('a different file digest cannot reopen the same saved observation or feed a numbered follow-up',()=>{
  const [first,reply]=saved()
  first.attachments=[attachment(replacement)]
  assert.equal(Boolean(resolveSource([first,reply],reply,1)),false,'the old citation opened the replacement video')
  const follow={id:'follow',role:'user',content:'Show source 1 again.'}
  assert.deepEqual(evidence([first,reply,follow]).sources,[])
  assert.equal(reply.sources[0].text,'The dispatch board reads 64 crates.')
})

test('a fresh, explicitly attached video may establish a new citation at the same time',()=>{
  const [first,reply]=saved()
  const next=user(attachment(replacement),'second')
  const fresh=evidence([first,reply,next]).sources
  assert.equal(fresh.length,1)
  assert.equal(fresh[0].videoSha256,replacement)
  assert.equal(fresh[0].message,'second')
  assert.equal(fresh[0].videoTimeMs,1000)
})

test('legacy saved citations and unmodified document citations remain readable',()=>{
  const [first,reply]=saved()
  delete reply.sources[0].videoSha256
  assert.ok(resolveSource([first,reply],reply,1))
  const wrongTime={...reply,sources:[{...reply.sources[0],videoTimeMs:1001}]}
  assert.equal(resolveSource([first,wrongTime],wrongTime,1),undefined)
  const doc=user({name:'dispatch.pdf',format:'pdf',bytes:12,text:'The dispatch board reads 64 crates.'},
    'doc','Read page 1 of dispatch.pdf.')
  const ordinary=answer(evidence([doc]).sources)
  assert.equal(ordinary.sources.length,1)
  assert.ok(resolveSource([doc,ordinary],ordinary,1))
  assert.equal(Object.hasOwn(ordinary.sources[0],'videoSha256'),false)
})
