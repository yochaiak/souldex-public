import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'

const build=await rolldown({input:new URL('../src/chat/dataBridge.ts',import.meta.url).pathname,platform:'node',plugins:[{
  name:'byte-check-progress',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>globalThis.progressCall(cmd,args)'}
}]})
const bundle=await build.generate({format:'es'})
await build.close()
const {dataJob,dataProgressPresentation}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))
const event=(current)=>({phase:'verify',current,total:0})

test('byte verification reports an actual completed check count with unknown total in both languages',()=>{
  for(const [locale,label] of [['en','Document byte checks completed'],['he','מסמכים שתוכנם נבדק']]){
    for(const count of [0,1,12]){
      const shown=dataProgressPresentation(event(count),locale)
      assert.equal(shown.label,label)
      assert.equal(shown.counter,String(count))
      assert.equal(shown.unknownTotal,true)
      assert.equal(shown.range,undefined)
    }
  }
})

test('cancelled and completed verification jobs cannot publish late progress',async t=>{
  let resolve,channel
  const updates=[],calls=[]
  globalThis.progressCall=async(cmd,{message,events})=>{
    assert.equal(cmd,'data')
    calls.push(message.op)
    if(message.op==='stop')return {ok:true}
    channel=events
    return new Promise(done=>{resolve=done})
  }
  t.after(()=>delete globalThis.progressCall)
  const abort=new AbortController()
  const pending=dataJob('owner',{op:'query'},abort.signal,p=>updates.push(p))
  channel.onmessage(event(0));channel.onmessage(event(1))
  abort.abort()
  channel.onmessage(event(2))
  resolve({complete:true})
  await assert.rejects(pending,{name:'AbortError'})
  assert.deepEqual(updates,[event(0),event(1)])
  assert.deepEqual(calls,['query','stop'])
  updates.length=0
  const next=dataJob('owner',{op:'query'},new AbortController().signal,p=>updates.push(p))
  channel.onmessage(event(0));channel.onmessage(event(1))
  const query={phase:'query',current:0,total:1}
  channel.onmessage(query)
  resolve({complete:true})
  assert.deepEqual(await next,{complete:true})
  channel.onmessage(event(2))
  assert.deepEqual(updates,[event(0),event(1),query])
})
