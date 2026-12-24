import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,assets
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

const owner='a'.repeat(32)
const trip={id:owner,title:'Trip',updated:1,model:'local',policy:'off',versions:[],rev:1,messages:[
  {id:'q1',role:'user',content:'Plan a trip'},
  {id:'a1',role:'assistant',content:'Saved itinerary',state:'done'}]}

// The production app with its saved conversations held back, as on a slow
// disk. Each test decides when the restore finishes.
async function launch(t,{he=false,saved=[trip]}={}){
  const page=await browser.newPage({offline:true,locale:he?'he-IL':'en-US',viewport:{width:he?390:1300,height:830}})
  page.setDefaultTimeout(8000)
  const errors=[],chats=new Map(saved.map(chat=>[chat.id,chat]))
  let restore,finishRead
  const list=new Promise(resolve=>{restore=resolve}),read=new Promise(resolve=>{finishRead=resolve})
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{restore();finishRead();await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  await page.exposeFunction('localRequest',async(op,m)=>{
    if(m.op==='list'){await list;return [...chats.values()]}
    if(m.op==='models')return {models:['local']}
    if(m.op==='local_models')return m.action==='verify'?{sha256:'b'.repeat(64)}:
      {profiles:[{name:'local',sha256:'b'.repeat(64),bytes:1,maxContext:4096}],packs:[],missing:0,pressure:1,ollama:true}
    if(m.op==='generate')return {type:'done',text:'Pack layers.',inputTokens:1,outputTokens:1,truncated:false}
    if(m.op==='math')return {exact:'56',latex:'56'}
    if(m.op==='read_document'){await read;return {sections:['Hotel booking'],bytes:Buffer.from(m.data,'base64').length}}
    if(m.op==='save'){chats.set(m.id,{...m.chat,rev:m.rev+1});return {rev:m.rev+1}}
    errors.push(op+'.'+m.op)
    throw Error('Unexpected '+m.op)
  })
  await page.addInitScript(({owner,he})=>{
    localStorage.setItem('conversation',owner)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(op,{message})=>window.localRequest(op,message)}
  },{owner,he})
  await page.goto('http://localhost/')
  const editor=page.locator('.sdComposer textarea')
  await editor.waitFor()
  return {page,editor,restore,finishRead,files:page.locator('.sdComposer .sdFiles'),
    send:page.getByRole('button',{name:he?'שליחת הודעה':'Send message',exact:true}),
    attach:(name,text)=>page.locator('.sdComposer input[type=file]').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(text)}),
    restored:()=>page.getByText('Saved itinerary',{exact:true}).waitFor(),
    answered:()=>page.locator('.sdProgress').waitFor({state:'detached'}),
    // Every new message with the conversation it was saved in.
    sent:()=>[...chats.values()].flatMap(chat=>chat.messages.filter(m=>m.role==='user'&&m.id!=='q1')
      .map(m=>[chat.id,m.content,...(m.attachments??[]).map(file=>file.name)]))}
}

for(const he of [false,true])test('text and files entered while a saved conversation loads stay in the composer, '+(he?'Hebrew':'English'),async t=>{
  const {page,editor,files,send,attach,sent,restore,restored,answered}=await launch(t,{he})
  const [first,second]=he?['מה כדאי לארוז',' לשבוע בהרים?']:['What should I pack',' for a week in the mountains?']
  await attach('notes.txt','Rain expected')
  await files.getByText('notes.txt').waitFor()
  await editor.click()
  await page.keyboard.type(first)
  // Keep typing while the conversation arrives, without clicking again.
  restore()
  await page.keyboard.type(second,{delay:25})
  await restored()
  assert.equal(await editor.inputValue(),first+second)
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.equal(await editor.evaluate(el=>getComputedStyle(el).direction),he?'rtl':'ltr')
  assert.match(await files.innerText(),/notes\.txt/)
  await send.click()
  await answered()
  assert.deepEqual(sent(),[[owner,first+second,'notes.txt']])
  assert.equal(await editor.inputValue(),'')
  assert.equal(await files.count(),0)
})

test('a file still being read when the saved conversation opens is attached to it',async t=>{
  const {page,editor,files,send,attach,restore,restored,finishRead}=await launch(t)
  await editor.fill('Summarize the booking')
  await attach('booking.pdf','%PDF')
  const reading=page.locator('.sdAttachmentProgress')
  await reading.getByText('booking.pdf').waitFor()
  restore()
  await restored()
  assert.ok(await reading.isVisible())
  finishRead()
  await files.getByText('booking.pdf').waitFor()
  assert.equal(await editor.inputValue(),'Summarize the booking')
  assert.ok(await send.isEnabled())
})

test('Send waits for the saved conversation and reaches it once',async t=>{
  const {page,editor,send,sent,restore,restored,answered}=await launch(t)
  // Arithmetic needs no model, so only the pending restore holds it back.
  await editor.fill('What is 7*8?')
  assert.ok(await send.isDisabled())
  // Choosing a model must not turn Send on early either.
  await page.getByRole('button',{name:'Local models',exact:true}).click()
  await page.getByRole('button',{name:'Test and choose automatically',exact:true}).click()
  await page.getByText('Local reply received').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await send.isDisabled())
  await editor.press('Enter')
  restore()
  await restored()
  assert.deepEqual(sent(),[])
  assert.equal(await editor.inputValue(),'What is 7*8?')
  await editor.press('Enter')
  await editor.press('Enter')
  await answered()
  assert.deepEqual(sent(),[[owner,'What is 7*8?']])
})

for(const missing of [false,true])test((missing?'a saved conversation that no longer exists':'choosing New chat during the restore')+
  ' leaves the text in a new conversation',async t=>{
  const {page,editor,send,sent,restore,answered}=await launch(t,missing?{saved:[]}:{})
  await editor.fill('What is 7*8?')
  if(!missing)await page.getByRole('button',{name:'New chat',exact:true}).click()
  restore()
  await send.click()
  await answered()
  assert.equal(sent().length,1)
  assert.notEqual(sent()[0][0],owner)
  assert.equal(sent()[0][1],'What is 7*8?')
})

// The conversation gets its id with the first message. Typing goes on through that moment.
for(const [name,he,missing] of [['New chat, English',false,false],['New chat, Hebrew',true,false],['the launch screen without saved chats',false,true]])
test('text typed right after the first message stays in the composer: '+name,async t=>{
  const {page,editor,sent,restore,restored,answered}=await launch(t,missing?{saved:[]}:{he})
  const newChat=page.getByRole('button',{name:he?'שיחה חדשה':'New chat',exact:true})
  const [first,next]=he?['מה כדאי לארוז לחורף?','וגם לילדים?']:['What should I pack for winter?','And for the children?']
  await page.setViewportSize({width:1300,height:830})
  restore()
  if(missing)await editor.click()
  else{await restored();await newChat.click();await page.locator('.sdResponse').waitFor({state:'detached'})}
  // New chat moves the caret to the composer with the next frame.
  await page.waitForFunction(()=>document.activeElement?.matches('.sdComposer textarea'))
  await page.keyboard.type(first)
  await page.keyboard.press('Enter')
  await page.keyboard.type(next,{delay:25})
  await page.getByText('Pack layers.',{exact:true}).waitFor()
  await answered()
  assert.equal(await editor.inputValue(),next)
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.deepEqual(sent().map(row=>row[1]),[first])
  // The unsent text belongs to this conversation, not to the next new one.
  await newChat.click()
  await page.locator('.sdResponse').waitFor({state:'detached'})
  assert.equal(await editor.inputValue(),'')
  await page.locator('.sdTitle').filter({hasText:first}).click()
  await page.getByText('Pack layers.',{exact:true}).waitFor()
  assert.equal(await editor.inputValue(),next)
})

for(const he of [false,true])test('a file attached before a data conversation opens says how to continue, '+(he?'Hebrew':'English'),async t=>{
  const source={id:'c'.repeat(32),version:'d'.repeat(64),name:'Sales.csv',files:1,bytes:2048}
  const {page,editor,files,send,attach,restore,restored}=await launch(t,{he,saved:[{...trip,datasets:[source]}]})
  const text=he?'מה סך המכירות בכל חודש?':'What are the total sales per month?'
  await attach('notes.txt','Exclude returns')
  await files.getByText('notes.txt').waitFor()
  await editor.fill(text)
  restore()
  await restored()
  const alert=page.getByRole('alert')
  await alert.getByText(he?'יש להסיר את הקבצים המצורפים':'Remove the attached files').waitFor()
  assert.equal(await editor.inputValue(),text)
  assert.ok(await send.isDisabled())
  await files.getByRole('button',{name:he?'הסרת קובץ מצורף':'Remove attachment'}).click()
  assert.equal(await alert.count(),0)
  assert.ok(await send.isEnabled())
})
