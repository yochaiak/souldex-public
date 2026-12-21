import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser, assets
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})
const button=(where,name)=>where.getByRole('button',{name,exact:true})
async function rendered(t) {
  const page=await browser.newPage({viewport:{width:1380,height:840},locale:'en-US'})
  page.setDefaultTimeout(4500)
  // Page reloads exercise the same conversation history while browser contexts
  // are isolated per test. No native bridge, disk store or inference worker.
  const saved=new Map(),unexpected=[]
  page.on('pageerror',error=>unexpected.push(error.message))
  t.after(async()=>{await page.close();assert.deepEqual(unexpected,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if (url.origin!=='http://localhost'||!assets.has(path)) {
      unexpected.push(path)
      return route.abort()
    }
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  await page.exposeFunction('localRequest',(command,m)=>{
    if(command==='studio'&&m.op==='list')return Array.from(saved.values())
    if(command==='studio'&&m.op==='save') {
      const rev=saved.get(m.id)?.rev??0
      assert.equal(m.rev,rev)
      saved.set(m.id,{...m.chat,rev:rev+1})
      return {rev:rev+1}
    }
    if(command==='infer'&&m.op==='models')return {models:['gemma4:12b']}
    unexpected.push(command+'.'+m.op)
    throw Error('Unexpected request')
  })
  await page.addInitScript(()=>{
    localStorage.setItem('local_model','missing')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command,{message,events}){
      if(command==='infer'&&message.op==='stop'&&message.id===window.pending?.id){
        window.stopRequests=(window.stopRequests??0)+1
        if(!window.holdStop)window.reply('')
        return {}
      }
      if(command==='infer'&&message.op==='generate'){
        return new Promise(resolve=>{
          window.pending=message
          window.notifyBytes=bytes=>events.onmessage(String(bytes))
          window.reply=text=>{
            delete window.pending
            delete window.notifyBytes
            delete window.reply
            resolve({type:'done',text,inputTokens:1,outputTokens:1,truncated:false})
          }
        })
      }
      return window.localRequest(command,message)
    }}
  })
  await page.goto('http://localhost/')
  await page.locator('.sdComposer textarea').waitFor()
  return {page,saved}
}

async function pending(page,purpose,phase) {
  await page.waitForFunction(value=>window.pending?.purpose===value,purpose)
  await page.locator('.sdProgress').getByText(phase,{exact:true}).waitFor()
  return page.evaluate(()=>window.pending.messages[0].content)
}
async function finish(page,answer){
  await page.evaluate(text=>window.reply(text),answer)
  await page.locator('.sdProgress').waitFor({state:'hidden'})
}
async function send(page,text){
  const editor=page.locator('.sdComposer textarea')
  await editor.fill(text)
  await editor.press('Enter')
}

test('chat works with an absent saved model, automatic language and no setup screens',async t=>{
  const {page,saved}=await rendered(t)
  assert.equal(await page.locator('dialog,.sdBuild,.sdPicker,.sdLanguage,.sdModelOption').count(),0)
  assert.doesNotMatch(await page.locator('.sdChat').innerText(),/Experience|SOUL mode|gemma|[Kk]iB|[Tt]okens/)
  await send(page,'איך זה עובד?')
  assert.match(await pending(page,'chat','Writing'),/Answer in Hebrew only/)
  assert.equal(await page.evaluate(()=>window.pending.model),'gemma4:12b')
  await finish(page,'בקצרה כך זה עובד.')
  assert.equal(Array.from(saved.values())[0].policy,'auto')
  await send(page,'why he answer in 2 languages? english and hebrew')
  assert.match(await pending(page,'chat','Writing'),/Answer in English only/)
  await finish(page,'I follow the language of your message.')
  assert.doesNotMatch(await page.locator('.sdResponse').last().innerText(),/gemma|[א-ת]/)
  await button(page,'Switch app menus to Hebrew').click()
  await page.reload()
  await page.locator('.sdResponse').last().waitFor()
  assert.equal(await page.locator('.sdChat').getAttribute('dir'),'rtl')
  await page.setViewportSize({width:320,height:680})
  await send(page,'What about tomorrow?')
  assert.match(await pending(page,'chat','כתיבת תשובה'),/Answer in English only/)
  await finish(page,'There is no meeting tomorrow.')
  assert.deepEqual(await page.locator('.sdChat,.sdBar,.sdComposer,.sdToolbar')
    .evaluateAll(nodes=>nodes.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[])
})

test('a brief go-ahead can act on a prior proposal, learns the right context, and exposes no counters',async t=>{
  const {page}=await rendered(t)
  await send(page,'Suggest one idea for an app. Please wait before making it.')
  await pending(page,'route','Understanding your request')
  await page.evaluate(()=>window.reply(JSON.stringify({action:'chat'})))
  await pending(page,'chat','Writing')
  await finish(page,'A single button for tracking water intake.')
  await send(page,'Go ahead.')
  await pending(page,'route','Understanding your request')
  assert.match(await page.evaluate(()=>JSON.stringify(window.pending.messages)),/water intake/)
  await page.evaluate(()=>window.reply(JSON.stringify({action:'build',goal:'Make a water tracker'})))
  await pending(page,'build','Building the app')
  await page.evaluate(()=>window.notifyBytes('2048'))
  assert.doesNotMatch(await page.locator('.sdProgress').innerText(),/KiB|tokens/)
  await button(page,'Stop generating').click()
  await page.locator('.sdProgress').waitFor({state:'hidden'})
  assert.equal(await page.locator('dialog').count(),0)
})

test('a standing conversational instruction survives a restart, a one-turn override and an interruption',async t=>{
  const {page,saved}=await rendered(t)
  await send(page,'מעכשיו תענה בעברית. מהי למידה?')
  assert.match(await pending(page,'chat','Writing'),/Answer in Hebrew only/)
  await finish(page,'למידה היא רכישת מיומנויות או ידע.')
  await page.reload()
  await page.locator('.sdResponse').last().waitFor()
  await send(page,'Can you give one very brief example?')
  assert.match(await pending(page,'chat','Writing'),/Answer in Hebrew only/)
  assert.match(await page.evaluate(()=>window.pending.messages.at(-1).content),/בעברית בלבד/)
  await finish(page,'לימוד רכיבה על אופניים.')
  await send(page,'Reply in English. Another example?')
  assert.match(await pending(page,'chat','Writing'),/Answer in English only/)
  await finish(page,'Reading a map.')
  await send(page,'And another example?')
  assert.match(await pending(page,'chat','Writing'),/Answer in Hebrew only/)
  await button(page,'Stop generating').click()
  await page.locator('.sdProgress').waitFor({state:'hidden'})
  await button(page,'Regenerate').click()
  assert.match(await pending(page,'chat','Writing'),/Answer in Hebrew only/)
  await finish(page,'נגינה בפסנתר.')
  assert.equal(saved.size,1)
  const chat=Array.from(saved.values())[0]
  assert.equal(chat.messages.filter(m=>m.content==='And another example?').length,1)
  assert.equal(chat.messages.at(-2).content,'And another example?')
})

for(const he of [false,true])test('delayed cancellation stays clear across conversations and preserves a draft in '+(he?'Hebrew':'English'),async t=>{
  const {page,saved}=await rendered(t)
  if(he){
    await button(page,'Switch app menus to Hebrew').click()
    await page.setViewportSize({width:320,height:650})
  }
  const editor=page.locator('.sdComposer textarea'),status=page.locator('.sdProgress')
  const question=he?'איך אפשר ללמוד לנגן בגיטרה?':'How can I learn to play the guitar?'
  const draft=he?'אשמח לתרגיל קצר.':'Please include a short exercise.'
  await send(page,question)
  await pending(page,'chat',he?'כתיבת תשובה':'Writing')
  await page.evaluate(()=>{window.holdStop=true})
  await editor.fill(draft)
  const stop=button(page,he?'עצירת התשובה':'Stop generating')
  await stop.click()
  if(process.env.UX_SHOTS)await page.screenshot({path:process.env.UX_SHOTS+'/'+(he?'he':'en')+'-stopping.png'})
  assert.match(await status.innerText(),he?/הפעולה נעצרת…/:/Stopping…/)
  assert.equal(await stop.getAttribute('aria-disabled'),'true')
  await stop.press('Enter')
  assert.equal(await page.evaluate(()=>window.stopRequests),1)
  assert.equal(await editor.inputValue(),draft)
  await button(page,he?'שיחה חדשה':'New chat').click()
  const background=page.locator('.sdReturnJob')
  await background.waitFor()
  assert.match(await background.innerText(),he?/הפעולה נעצרת…/:/Stopping…/)
  assert.match(await background.innerText(),new RegExp(question.slice(0,-1)))
  assert.equal(await button(page,he?'עצירת המשימה ברקע':'Stop background task').getAttribute('aria-disabled'),'true')
  assert.deepEqual(await page.locator('.sdChat,.sdComposer,.sdToolbar,.sdProgress,.sdReturnJob')
    .evaluateAll(nodes=>nodes.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[])
  if(process.env.UX_SHOTS)await page.screenshot({path:process.env.UX_SHOTS+'/'+(he?'he':'en')+'-background.png'})
  await background.press('Enter')
  await background.waitFor({state:'detached'})
  await editor.waitFor()
  await page.waitForFunction(()=>document.activeElement===document.querySelector('.sdComposer textarea'))
  assert.equal(await editor.inputValue(),draft)
  await stop.focus()
  await finish(page,'')
  await page.waitForFunction(()=>document.activeElement===document.querySelector('.sdComposer textarea'))
  assert.equal(Array.from(saved.values())[0].messages.at(-1).state,'stopped')
  assert.equal(await editor.inputValue(),draft)
  assert.ok(await button(page,he?'שליחת הודעה':'Send message').isEnabled())
})
