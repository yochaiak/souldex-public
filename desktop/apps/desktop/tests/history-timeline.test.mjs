import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:fileURLToPath(new URL('../src/chat/timelineRecords.ts',import.meta.url)),platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {timelineEvents,findTimeline}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

test('timeline derives outcomes, local evidence and real saved times without restricted result text',()=>{
  const now=Date.now(),chat={id:'owner',versions:[{id:'version',owner:'owner',title:'Calculator',created:now-1000}],messages:[
    {id:'project',role:'user',content:'Build the calculator',attachments:[{name:'Requirements.txt'}]},
    {id:'project-answer',role:'assistant',state:'done',content:'Delivered',version:'version',objective:{phase:'complete'},
      writing:{owner:'owner',name:'Report.pdf',hash:'a'.repeat(64),bytes:123},execution:[{}]},
    {id:'analysis',role:'user',content:'Check source A'},
    {id:'analysis-answer',role:'assistant',state:'done',content:'PRIVATE ROW VALUES',data:{},objective:{phase:'partial'}},
    {id:'library',role:'user',content:'Search the library'},
    {id:'library-answer',role:'assistant',state:'stopped',content:'REVOKED NOTE',libraryAnswer:'private',objective:{phase:'executing'}},
    {id:'pending',role:'user',content:'Next objective'}]}
  const events=timelineEvents(chat)
  assert.deepEqual(events.map(event=>event.status),['complete','partial','stopped','pending'])
  assert.equal(events[0].time,now-1000)
  assert.equal(events[1].time,undefined)
  assert.deepEqual(events[0].evidence.map(item=>item.kind),['attachment','project','file','execution'])
  assert.deepEqual(events[1].evidence,[{kind:'analysis',label:''}])
  assert(!JSON.stringify(events).match(/PRIVATE ROW VALUES|REVOKED NOTE/))
  assert.deepEqual(findTimeline(events,'calculator report','en').map(e=>e.turn),['project'])
  assert.deepEqual(findTimeline(events,'חלקית','he').map(e=>e.turn),['analysis'])
})
