import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {rolldown} from 'rolldown'
import {build} from 'vite'

const input=fileURLToPath(new URL('../src/chat/speech.ts',import.meta.url))
const bundle=await rolldown({input,platform:'node'})
const {output}=await bundle.generate({format:'es'})
await bundle.close()
const {fragments,SpeechPlayer}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=speech.mjs').toString('base64'))

test('reads visible prose in its own language without link destinations, code or speech commands',()=>{
  const sample='**Hello** [Sam](https://example.org/private). [S10]\n\nשלום, עולם! [[rate 90]]\n\n```\nprivate\n```'
  assert.deepEqual(fragments(sample,'he'),[{language:'en',text:'Hello Sam.'},{language:'he',text:'שלום, עולם!'}])
  assert.deepEqual(fragments('42.5%','he'),[{language:'he',text:'42.5%'}])
  assert.deepEqual(fragments('https://example.org/private','en'),[])
  assert.deepEqual(fragments('<!-- private -->','en'),[])
})

test('keeps complete Unicode text within the native byte budget and rejects oversized inputs',()=>{
  const long='A'+'😄'.repeat(1400)
  const parts=fragments(long,'he')
  assert.equal(parts.map(p=>p.text).join(''),long)
  assert.ok(parts.every(p=>Buffer.byteLength(p.text)<=2048&&p.language==='en'))
  assert.throws(()=>fragments('א'.repeat(32769),'he'),/speech_limit/)
})

test('stopping a queued or outdated request never cancels the next message',async()=>{
  const events=[],statuses=[]
  let resolve,id=0
  const player=new SpeechPlayer(request=>{
    events.push(request)
    if(request.op==='speech_stop')return Promise.resolve()
    return new Promise(r=>{resolve=r})
  },()=>String(++id))
  const stop=player.play('Hi. שלום.','en',s=>statuses.push(s))
  await Promise.resolve()
  const queued=player.play('Skip.','en',()=>{})
  queued()
  player.play('הודעה אחרת.','en',()=>{})
  assert.deepEqual(events.map(q=>q.op),['speech','speech_stop'])
  assert.equal(events[1].id,events[0].id)
  resolve()
  await new Promise(r=>setImmediate(r))
  stop()
  assert.deepEqual(events.map(q=>q.text),['Hi.',undefined,'הודעה אחרת.'])
  assert.deepEqual(statuses,['playing','idle'])
  resolve()
})

test('a missing voice aborts remaining text and reports a recoverable error',async()=>{
  const status=[]
  let count=0
  const player=new SpeechPlayer(async()=>{count++;throw Error('unavailable')},()=>String(count))
  player.play('Hi. שלום.','en',s=>status.push(s))
  await new Promise(r=>setImmediate(r))
  assert.deepEqual(status,['playing','failed'])
  assert.equal(count,1)
  player.play('  ','en',s=>status.push(s))
  player.play('x'.repeat(70000),'en',s=>status.push(s))
  assert.deepEqual(status.slice(2),['empty','long'])
  assert.equal(count,1)
})

test('offline message controls stop on switching, Escape, second click and unmount',async t=>{
  // No native playback. The browser records all IPC and can only complete
  // a simulated speech request when stopped.
  const entry=fileURLToPath(new URL('../speech-test.tsx',import.meta.url))
  const code=`
import {createRoot} from 'react-dom/client'
import {ReadAloud} from './src/chat/ReadAloud'
window.calls=[]
let active
window.__TAURI_INTERNALS__={invoke:(name,{message})=>{
  if(name!=='studio')throw Error('unexpected IPC')
  window.calls.push(message)
  if(message.op==='speech_stop'){
    if(active?.id===message.id)active.end()
    return Promise.resolve()
  }
  if(window.fail)return Promise.reject('unavailable')
  return new Promise(end=>{active={id:message.id,end}})
}}
const root=createRoot(document.body)
window.unmount=()=>root.unmount()
root.render(<><ReadAloud text="Hello" locale="he"/><ReadAloud text="שלום" locale="en"/></>)`
  const assets=await build({configFile:false,logLevel:'error',
    plugins:[{name:'speech-test',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}],
    build:{write:false,rollupOptions:{input:entry}}})
  const browser=await chromium.launch({args:['--mute-audio','--disable-background-networking'],
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
  t.after(()=>browser.close())
  const page=await browser.newPage({offline:true})
  page.setDefaultTimeout(3000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.addScriptTag({type:'module',content:assets.output.find(a=>a.isEntry).code})
  const hebrew=page.getByRole('button',{name:'הקראה בקול',exact:true})
  const english=page.getByRole('button',{name:'Read aloud',exact:true})
  await hebrew.click()
  await page.getByRole('button',{name:'עצירת ההקראה (Esc)'}).waitFor()
  await english.click()
  await page.getByRole('button',{name:'Stop reading (Esc)'}).waitFor()
  await page.keyboard.press('Escape')
  await english.click()
  await page.getByRole('button',{name:'Stop reading (Esc)'}).click()
  await page.evaluate(()=>window.fail=true)
  await hebrew.click()
  assert.equal(await page.getByRole('status').innerText(),'הקול המקומי אינו זמין.')
  await page.evaluate(()=>window.fail=false)
  await hebrew.click()
  await page.getByRole('button',{name:'עצירת ההקראה (Esc)'}).waitFor()
  await page.evaluate(()=>window.unmount())
  const calls=await page.evaluate(()=>window.calls)
  assert.deepEqual(calls.map(q=>q.language||q.op),
    ['en','speech_stop','he','speech_stop','he','speech_stop','en','en','speech_stop'])
  for(const i of [0,2,4,7])assert.equal(calls[i].id,calls[i+1].id)
  assert.deepEqual(errors,[])
})
