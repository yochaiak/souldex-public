import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

// Exercise the production composer and permission broker. The controller
// can report progress but records any attempt to send, cancel or navigate.
const entry=fileURLToPath(new URL('../composer-status-test.tsx',import.meta.url))
const code=`
import './src/styles.css'
import './src/chat/Chat.css'
import {useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Composer,useStopControl} from './src/chat/Composer'
import {voice} from './src/chat/voice'
import {withApproval} from './src/chat/permissions'

const locale=navigator.language==='he-IL'?'he':'en'
const drafts=window.drafts=new Map()
const record=(...args)=>window.actions.push(args)
window.actions=[]
window.__TAURI_INTERNALS__={invoke:(op,{message})=>record(op,message.op)}
window.requireReview=()=>{void withApproval(ticket=>{
  if(ticket)record('approved')
  return Promise.resolve({approval:{ticket:'test',reason:'run',scope:'workspace',command:['node','test.js']}})
},new AbortController().signal).catch(()=>record('denied'))}
function Frame(){
  const editor=useRef(),intake=useRef()
  const [reading,setReading]=useState(false)
  const [state,set]=useState({id:'one',busy:true,project:false,passed:1})
  window.advance=patch=>set(old=>({...old,...patch}))
  const {id,busy,project,passed}=state
  const message=Object.freeze({id,role:'assistant',model:'local',state:busy?'streaming':state.finished||'done',content:'',
    buildProgress:passed==null?undefined:{roadmap:{milestones:[{},{},{}]},passed:Array(passed).fill({}),completedPaths:[]},
    filePlan:state.files?{files:[{path:'index.html'},{path:'styles.css'}]}:undefined,
    draftFiles:state.files?{'styles.css':'body{}'}:undefined})
  const messages=Object.freeze([{id:'q',role:'user',content:'Build a reading list.'},message])
  const c={active:state.loading?undefined:Object.freeze({id:'chat',model:'local',messages,project,versions:Object.freeze([])}),models:state.offline?[]:['local'],
    model:state.offline?'':'local',modelInventory:'checked',busy,phase:'Preparing',
    send(text,files){record('send',text,files);return true},stop(){record('stop')}}
  const stopControl=useStopControl(c)
  return <div className="sdChat" lang={locale} dir={locale==='he'?'rtl':'ltr'}>
    <main className="sdConversation"><div className="sdStage"><div className="sdFoot">
      <Composer {...{stopControl,editor,intake,drafts,reading,setReading,locale,project,c}} t={voice[locale]}
        open={()=>record('open')} openProject={()=>record('project')} pin={()=>record('pin')}/>
    </div></div></main>
  </div>
}
createRoot(document.getElementById('root')).render(<Frame/>)
`

let browser,assets
before(async()=>{
  const bundle=await build({configFile:false,logLevel:'error',
    plugins:[{name:'composer-status',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}],
    build:{write:false,minify:false,rollupOptions:{input:entry}}})
  assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  const css=bundle.output.find(a=>a.fileName.endsWith('.css'))
  const js=bundle.output.find(a=>a.isEntry)
  assets.set('/','<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/'+css.fileName+
    '"><div id="root"></div><script type="module" src="/'+js.fileName+'"></script>')
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

async function open(t,he=false){
  const page=await browser.newPage({offline:true,locale:he?'he-IL':'en-US',viewport:{width:he?320:1080,height:650}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  page.setDefaultTimeout(4000)
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin!=='https://local.invalid'||!assets.has(pathname)){errors.push(pathname);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(pathname)),contentType:pathname==='/'?'text/html':
      pathname.endsWith('.js')?'application/javascript':'text/css'})
  })
  await page.goto('https://local.invalid/')
  const editor=page.getByRole('textbox')
  await editor.waitFor()
  return {page,editor,ask:page.locator('.sdCheckProgress'),status:page.locator('.sdProgress[role=status]'),
    actions:()=>page.evaluate(()=>window.actions),advance:patch=>page.evaluate(v=>window.advance(v),patch)}
}

for(const he of [false,true])test('progress stays live without sending or stopping in '+(he?'Hebrew':'English')+' UI',async t=>{
  const {page,editor,ask,status,actions,advance}=await open(t,he)
  const stop=page.getByRole('button',{name:he?'עצירת התשובה':'Stop generating'})
  const initial=await stop.boundingBox()
  // Ask in a different language from the menus.
  await editor.fill(he?'Any progress?':'מה הסטטוס?')
  await ask.waitFor()
  assert.deepEqual(await stop.boundingBox(),initial)
  assert.equal(await ask.getAttribute('aria-label'),he?'בדיקת התקדמות':'Check progress')
  if(he)await ask.click()
  else await editor.press('Enter')
  await status.getByText(he?/1 of 3/:/1 מתוך 3/).waitFor()
  assert.equal(await status.getAttribute('aria-live'),'polite')
  assert.equal(await status.getAttribute('aria-atomic'),'true')
  assert.equal(await status.locator('span').getAttribute('lang'),he?'en':'he')
  assert.equal(await editor.inputValue(),'')
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  await advance({passed:2})
  await status.getByText(he?/2 of 3/:/2 מתוך 3/).waitFor()
  await editor.fill('Status?')
  await ask.focus()
  await ask.press('Enter')
  await status.getByText(/2 of 3/).waitFor()
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await actions(),[])
  assert.deepEqual(await page.locator('.sdToolbar,.sdProgress,.sdComposer')
    .evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[])
  await advance({id:'next'})
  await status.getByText('Preparing').waitFor()
  await stop.click()
  assert.deepEqual(await actions(),[['stop']])
})

test('a file plan and an early project can answer, while a normal streamed reply leaves drafts alone',async t=>{
  const {editor,status,ask,actions,advance}=await open(t)
  await advance({passed:null,files:true})
  await editor.fill('How is it going?')
  await editor.press('Enter')
  await status.getByText(/1 of 2 planned files/).waitFor()
  await advance({id:'next',files:false,project:true})
  await status.getByText('Preparing').waitFor()
  await editor.fill('Progress?')
  await editor.press('Enter')
  await status.getByText('Work is in progress.',{exact:true}).waitFor()
  await advance({id:'chat',project:false})
  await status.getByText('Preparing').waitFor()
  await editor.fill('Status?')
  assert.equal(await ask.count(),0)
  await editor.press('Enter')
  assert.equal(await editor.inputValue(),'Status?')
  assert.deepEqual(await actions(),[])
  await advance({busy:false})
  await status.waitFor({state:'detached'})
  await editor.press('Enter')
  assert.deepEqual(await actions(),[['send','Status?',[]],['pin']])
})

test('complex drafts, IME composition, soft returns and attachments survive Enter while busy',async t=>{
  const {page,editor,ask,actions}=await open(t)
  for(const draft of ['Status? Then update the title.','מה הסטטוס? וגם תתקן את המסך','Any\nprogress?','`status`']){
    await editor.fill(draft)
    assert.equal(await ask.count(),0)
    await editor.press('Enter')
    assert.equal(await editor.inputValue(),draft)
  }
  await editor.fill('Status?')
  await editor.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  assert.equal(await editor.inputValue(),'Status?')
  await editor.press('Shift+Enter')
  assert.equal(await editor.inputValue(),'Status?\n')
  await editor.fill('Status?')
  await page.locator('input[type=file]').setInputFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('draft')})
  await page.locator('.sdFiles').waitFor()
  assert.equal(await ask.count(),0)
  await editor.press('Enter')
  assert.equal(await editor.inputValue(),'Status?')
  assert.match(await page.locator('.sdFiles').innerText(),/notes.txt/)
  assert.deepEqual(await actions(),[])
})

test('asking about progress cannot answer or obscure an outstanding approval request',async t=>{
  const {page,editor,ask,actions}=await open(t)
  await editor.fill('Status?')
  await ask.waitFor()
  await page.evaluate(()=>window.requireReview())
  const approval=page.getByRole('button',{name:'Allow once'})
  await approval.waitFor()
  assert.equal(await ask.count(),0)
  await editor.press('Enter')
  assert.ok(await approval.isVisible())
  assert.equal(await editor.inputValue(),'Status?')
  assert.deepEqual(await actions(),[])
})

test('a saved interrupted project supports an idle status question with the model unavailable',async t=>{
  const {page,editor,status,actions,advance}=await open(t)
  await advance({busy:false,passed:null,project:true,files:true,offline:true,finished:'stopped'})
  await status.waitFor({state:'detached'})
  const send=page.getByRole('button',{name:'Send message'})
  await editor.fill('Status? Also change the color.')
  assert.ok(await send.isDisabled())
  await editor.press('Enter')
  assert.deepEqual(await actions(),[])
  await editor.fill('Status?')
  assert.ok(await send.isEnabled())
  assert.equal(await page.getByRole('alert').count(),0)
  await editor.press('Enter')
  assert.deepEqual(await actions(),[['send','Status?',[]],['pin']])
})

test('keyboard denial returns to the intact draft instead of leaving focus on the page',async t=>{
  const {page,editor,actions}=await open(t,true)
  await editor.fill('הודעה להמשך')
  await page.evaluate(()=>window.requireReview())
  await page.getByRole('button',{name:'סירוב'}).press('Enter')
  await page.locator('.sdAccessCard').waitFor({state:'detached'})
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.equal(await editor.inputValue(),'הודעה להמשך')
  assert.deepEqual(await actions(),[['studio','revoke_approval'],['denied']])
})

test('an explicit interruption waits for the prior job to settle and sends the correction once',async t=>{
  const {page,editor,status,actions,advance}=await open(t)
  const text='Actually keep the original title.'
  await editor.fill(text)
  await editor.press('Enter')
  assert.deepEqual(await actions(),[])
  await page.getByRole('button',{name:'Stop and send this message'}).press('Enter')
  await status.getByText('Stopping… Your message will be sent when the task stops.').waitFor()
  const stop=page.getByRole('button',{name:'Stop generating'})
  assert.equal(await stop.getAttribute('aria-disabled'),'true')
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.equal(await page.locator('.sdInterrupt').count(),0)
  assert.equal(await editor.inputValue(),text)
  await stop.press('Enter')
  assert.deepEqual(await actions(),[['stop']])
  await advance({busy:false})
  await page.waitForFunction(()=>window.actions.some(row=>row[0]==='send'))
  assert.deepEqual(await actions(),[['stop'],['send',text,[]],['pin']])
})

test('editing a queued correction keeps the new draft ready for manual sending',async t=>{
  const {page,editor,status,actions,advance}=await open(t,true)
  await editor.fill('שמור את הכותרת המקורית')
  await page.getByRole('button',{name:'עצירה ושליחת ההודעה החדשה'}).press('Enter')
  await status.getByText('הפעולה נעצרת… ההודעה תישלח לאחר העצירה.').waitFor()
  await editor.fill('עדכון: שמור את הכותרת והצבע')
  await status.getByText('הפעולה נעצרת…',{exact:true}).waitFor()
  await editor.press('Enter')
  await advance({busy:false})
  await status.waitFor({state:'detached'})
  assert.deepEqual(await actions(),[['stop']])
  assert.equal(await editor.inputValue(),'עדכון: שמור את הכותרת והצבע')
  await editor.press('Enter')
  assert.deepEqual(await actions(),[['stop'],['send','עדכון: שמור את הכותרת והצבע',[]],['pin']])
})

test('text typed before a conversation opens joins its saved draft, along with a file still being read',async t=>{
  const {page,editor,actions,advance}=await open(t)
  await advance({busy:false,passed:null,loading:true})
  await page.evaluate(()=>{
    window.drafts.set('chat',{text:'Saved draft',files:[{name:'saved.txt',text:'saved'}],localOnly:true})
    window.__TAURI_INTERNALS__.invoke=()=>new Promise(resolve=>{window.finishRead=()=>resolve({sections:['new'],bytes:4})})
  })
  await editor.fill('Typed at launch')
  await page.locator('input[type=file]').setInputFiles({name:'new.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF')})
  await page.waitForFunction(()=>window.finishRead)
  await advance({loading:false})
  assert.equal(await editor.inputValue(),'Saved draft\n\nTyped at launch')
  assert.match(await page.locator('.sdFiles').innerText(),/saved\.txt/)
  await page.evaluate(()=>window.finishRead())
  await page.locator('.sdFiles').getByText('new.pdf').waitFor()
  assert.deepEqual(await page.evaluate(()=>[...window.drafts].map(([id,draft])=>[id,draft.localOnly])),[['chat',true]])
  await editor.press('Enter')
  const [[action,text,files]]=await actions()
  assert.deepEqual([action,text,files.map(file=>file.name)],['send','Saved draft\n\nTyped at launch',['saved.txt','new.pdf']])
})
