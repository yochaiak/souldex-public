import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

// Compile the real intake and composer into a disposable browser page. The
// native reader is a controlled local transport, never an extractor or model.
const entry=fileURLToPath(new URL('../attachment-test.tsx',import.meta.url))
const code=`
import './src/styles.css'
import './src/chat/Chat.css'
import {useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Composer,useStopControl} from './src/chat/Composer'
import {voice} from './src/chat/voice'
import {readFiles} from './src/chat/files'
const locale=navigator.language==='he-IL'?'he':'en'
const t=voice[locale]
const drafts=new Map()
window.sent=[]
window.read=(input,prior=[])=>readFiles(input,prior,t)
window.readWithProgress=async(input,prior=[])=>{
  const positions=[]
  const result=await readFiles(input,prior,t,{progress:(name,position,total)=>positions.push({name,position,total})})
  return {...result,positions}
}
window.calls=[]
window.queue=[]
window.__TAURI_INTERNALS__={async invoke(op,{message}){
  if(op!=='studio'||message.op!=='read_document'||Object.keys(message).sort().join()!=='data,format,op'){
    window.forbidden=true
    throw Error('Forbidden call')
  }
  const raw=atob(message.data)
  window.calls.push({format:message.format,length:raw.length,end:raw.slice(-5)})
  const next=window.queue.shift()
  if(next?.wait)await new Promise(resolve=>window.finish=resolve)
  if(next?.error)throw next.error
  return {bytes:raw.length,sections:next?.sections,...next?.override}
}}
function Frame(){
  const editor=useRef(),intake=useRef()
  const [reading,setReading]=useState(false)
  const [id,change]=useState('one')
  window.switchChat=change
  const c={active:{id,messages:[]},models:['local'],model:'local',busy:false,
    send(text,files){window.sent.push({text,files});return true}}
  const stopControl=useStopControl(c)
  return <div className="sdChat" lang={locale} dir={locale==='he'?'rtl':'ltr'}>
    <main className="sdConversation"><div className="sdStage"><div className="sdFoot">
      <Composer key={id} {...{stopControl,editor,intake,drafts,reading,setReading,locale,t,c}}
         open={item=>window.reviewed=item} pin={()=>{}}/>
    </div></div></main>
  </div>
}
createRoot(document.getElementById('root')).render(<Frame/>)
`
let assets,browser
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',
    plugins:[{name:'intake',resolveId:id=>id===entry?entry:undefined,load:id=>id===entry?code:undefined}],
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
  const page=await browser.newPage({offline:true,locale:he?'he-IL':'en-US',viewport:{width:he?320:1040,height:760}})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{
    const forbidden=await page.evaluate(()=>!!window.forbidden)
    await page.close()
    assert.equal(forbidden,false)
    assert.deepEqual(errors,[])
  })
  page.setDefaultTimeout(3500)
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin!=='https://intake.invalid'||!assets.has(pathname)){
      errors.push(pathname)
      return route.abort()
    }
    return route.fulfill({body:Buffer.from(assets.get(pathname)),contentType:pathname==='/'?'text/html':
      pathname.endsWith('.js')?'application/javascript':pathname.endsWith('.css')?'text/css':'application/octet-stream'})
  })
  await page.goto('https://intake.invalid/')
  const editor=page.locator('.sdComposer textarea')
  await editor.waitFor()
  return {page,editor,send:page.locator('.sdSend'),files:page.locator('.sdFiles'),picker:page.locator('input[type=file]')}
}

test('picker preserves blank page positions, current draft text and review, and never sends source bytes',async t=>{
  const {page,editor,picker,send,files}=await open(t)
  await editor.fill('Initial question')
  await page.evaluate(()=>window.queue.push({wait:true,sections:['','A','','דף רביעי','']}))
  const source=Buffer.concat([Buffer.alloc(50000,250),Buffer.from('final')])
  await picker.setInputFiles({name:'Report.PDF',mimeType:'application/pdf',buffer:source})
  await page.waitForFunction(()=>!!window.finish)
  assert.ok(await send.isDisabled())
  await editor.fill('Revised question')
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>window.sent.length),0)
  await page.evaluate(()=>window.finish())
  const review=files.locator('.sdAttachmentOpen')
  await review.click()
  assert.match(await review.innerText(),/5 pages/)
  const item={name:'Report.PDF',text:'\fA\f\fדף רביעי\f',format:'pdf',bytes:source.length}
  assert.deepEqual(await page.evaluate(()=>window.reviewed),item)
  assert.deepEqual(await page.evaluate(()=>window.calls),[{format:'pdf',length:source.length,end:'final'}])
  await send.click()
  assert.deepEqual(await page.evaluate(()=>window.sent),[{text:'Revised question',files:[item]}])
})

test('RTL drop failure keeps readable files and blocks sending across a draft switch until acknowledged',async t=>{
  const {page,editor,send,files}=await open(t,true)
  await editor.fill('מה כתוב בקובץ?')
  await page.evaluate(()=>{
    window.queue.push({error:'studio_read_locked'},{sections:['קטע ראשון','','עמודה\tתוצאה']})
    const transfer=new DataTransfer()
    transfer.items.add(new File(['a'],'locked.pdf'))
    transfer.items.add(new File(['b'],'מסמך-עברית-עם-שם-קובץ-ארוך-מאוד-במיוחד.docx'))
    transfer.items.add(new File(['literal'],'notes.txt'))
    document.querySelector('.sdComposer').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}))
  })
  const alert=page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(),/נעול/)
  assert.match(await files.innerText(),/Word/)
  assert.equal(await files.locator('.sdChip').count(),2)
  await files.locator('[data-format=docx] .sdAttachmentOpen').click()
  assert.equal(await page.evaluate(()=>window.reviewed.text),'קטע ראשון\f\fעמודה\tתוצאה')
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.sdChip,.sdAttachmentOpen,.sdAlert,.sdComposer')].every(
    el=>el.scrollWidth<=el.clientWidth+1)),true)
  await page.evaluate(()=>window.switchChat('two'))
  await alert.waitFor({state:'hidden'})
  await page.evaluate(()=>window.switchChat('one'))
  await alert.waitFor()
  assert.ok(await send.isDisabled())
  await editor.press('Enter')
  assert.equal(await page.evaluate(()=>window.sent.length),0)
  await page.locator('.sdAttachmentAccept').click()
  await send.click()
  const [sent]=await page.evaluate(()=>window.sent)
  assert.equal(sent.files.length,2)
  assert.deepEqual(sent.files[1],{name:'notes.txt',text:'literal'})
})

test('a cancelled paste cannot attach later or unlock a subsequent pending picker',async t=>{
  const {page,editor,picker,files,send}=await open(t)
  await editor.fill('Explain')
  await page.evaluate(()=>{
    window.queue.push({wait:true,sections:['discarded']},{wait:true,sections:['kept']})
    const transfer=new DataTransfer()
    transfer.items.add(new File(['old'],'old.pdf'))
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
  })
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>{window.old=window.finish;delete window.finish})
  await page.getByRole('button',{name:'Cancel attachment'}).press('Enter')
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  await picker.setInputFiles({name:'new.docx',mimeType:'application/octet-stream',buffer:Buffer.from('new')})
  await page.waitForFunction(()=>!!window.finish)
  await page.evaluate(()=>window.old())
  assert.ok(await send.isDisabled())
  await page.evaluate(()=>window.finish())
  await files.waitFor()
  assert.equal(await files.locator('.sdChip').count(),1)
  assert.match(await files.innerText(),/new.docx/)
  await send.click()
  assert.equal(await page.evaluate(()=>window.sent[0].files[0].text),'kept')
})

test('document validation, duplicate names, mixed budgets and native errors fail closed',async t=>{
  const {page}=await open(t)
  const result=await page.evaluate(async()=>{
    const doc=new File(['x'],'a.pdf'),text=new File(['a'],'a.txt')
    const reject=async entry=>{
      window.queue.push(entry)
      const {items,warning}=await window.read([doc])
      return items.length===0&&!!warning&&!warning.includes('private/sensitive')
    }
    const invalid=[]
    for(const sections of [['','\n'],['bad\fpage'],['a\u0000b'],['\ud800'],[3],null,
      ['א'.repeat(524288),''],new Array(2049).fill('page')]){
      invalid.push(await reject({sections}))
    }
    invalid.push(await reject({sections:['ok'],override:{bytes:2}}))
    for(const key of ['empty','locked','limit','invalid','unavailable'])invalid.push(await reject({error:'studio_read_'+key}))
    invalid.push(await reject({error:'private/sensitive'}))
    const before=window.calls.length
    invalid.push(!!(await window.read([{name:'heavy.pdf',size:12*1024*1024+1}])).warning)
    invalid.push(!!(await window.read([new File(['more'],'e\u0301.DOCX')],[{name:'É.docx',text:'a'}])).warning)
    invalid.push(!!(await window.read([text],[{name:'full',text:'a'.repeat(262144)}])).warning)
    const untouched=window.calls.length===before
    const prior=[{name:'one.pdf',format:'pdf',text:'x'.repeat(1048576)}]
    window.queue.push({sections:['y'.repeat(1048576)]})
    const mixed=await window.read([doc,text],prior)
    const overflow=await window.read(Array.from({length:6},(_,i)=>new File(['a'],i+'.txt')))
    return {valid:invalid.every(Boolean),untouched,bytes:mixed.items.length,warn:!!mixed.warning,
      count:overflow.items.length,overflow:!!overflow.warning}
  })
  assert.deepEqual(result,{valid:true,untouched:true,bytes:2,warn:true,count:5,overflow:true})
})

test('Office attachments retain only ordered, locally extracted sections for review',async t=>{
  const {page,editor,picker,files,send}=await open(t)
  const deck=['Opening','','Conclusions'],book=['Sales\nA1: North\tB1*: 42','Costs\nA1: 14']
  await page.evaluate(([a,b])=>window.queue.push({sections:a},{sections:b}),[deck,book])
  await editor.fill('Review both files.')
  await picker.setInputFiles(['Plan.PPTX','Costs.xlsx'].map(name=>({name,mimeType:'application/octet-stream',buffer:Buffer.from('PK-local')})))
  await files.locator('[data-format=xlsx]').waitFor()
  assert.equal(await page.locator('.sdAttachmentAnnouncement').textContent(),'2 attachments added.')
  assert.match(await files.innerText(),/PowerPoint · 3 slides/)
  assert.match(await files.innerText(),/Excel · 2 sheets/)
  await send.click()
  const [sent]=await page.evaluate(()=>window.sent)
  assert.deepEqual(sent.files,[{name:'Plan.PPTX',format:'pptx',bytes:8,text:deck.join('\f')},
    {name:'Costs.xlsx',format:'xlsx',bytes:8,text:book.join('\f')}])
})

for(const he of [false,true])test('batch attachment progress reports the actual file and cancellation preserves existing work in '+(he?'Hebrew':'English'),async t=>{
  const {page,editor,picker,files,send}=await open(t,he)
  const draft=he?'טיוטה שמורה לצורך השוואה':'Keep this comparison draft'
  const firstName=he?'מסמך-עברית-עם-שם-ארוך-מאוד-לבדיקת-פעולת-הצירוף.pdf':'Quarterly-accounting-report-with-a-long-descriptive-filename.pdf'
  const secondName=he?'סיכום-הפגישה-לצורך-השוואת-מסמכים.docx':'Meeting-summary.docx'
  await editor.fill(draft)
  await picker.setInputFiles({name:'existing.txt',mimeType:'text/plain',buffer:Buffer.from('Existing text')})
  await files.locator('.sdChip').waitFor()
  await page.evaluate(()=>window.queue.push({wait:true,sections:['First result']},{wait:true,sections:['Late result']},
    {sections:['Must not read']}))
  await picker.setInputFiles([firstName,secondName,'third.xlsx'].map(name=>({name,mimeType:'application/octet-stream',buffer:Buffer.from('document')})))
  await page.waitForFunction(()=>!!window.finish)
  const progress=page.locator('.sdAttachmentProgress'),status=progress.getByRole('status')
  if(process.env.UX_SHOTS)await page.screenshot({path:process.env.UX_SHOTS+'/'+(he?'he':'en')+'-batch-reading.png'})
  await progress.getByText(he?'קריאת קובץ 1 מתוך 3':'Reading file 1 of 3',{exact:true}).waitFor({timeout:1800})
  assert.equal(await status.getAttribute('aria-live'),'polite')
  assert.equal(await progress.locator('bdi').getAttribute('title'),firstName)
  assert.equal(await progress.locator('bdi').textContent(),firstName)
  assert.equal(await files.locator('.sdChip').count(),1)
  assert.ok(await send.isDisabled())
  assert.ok(await progress.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.evaluate(()=>{const finish=window.finish;delete window.finish;finish()})
  await page.waitForFunction(()=>!!window.finish)
  await progress.getByText(he?'קריאת קובץ 2 מתוך 3':'Reading file 2 of 3',{exact:true}).waitFor()
  assert.equal(await progress.locator('bdi').textContent(),secondName)
  const cancel=progress.getByRole('button',{name:he?'ביטול צירוף הקבצים':'Cancel attachments'})
  await cancel.press('Enter')
  await progress.waitFor({state:'detached'})
  assert.ok(await editor.evaluate(el=>el===document.activeElement))
  assert.equal(await editor.inputValue(),draft)
  assert.equal(await files.locator('.sdChip').count(),1)
  const announcement=page.locator('.sdAttachmentAnnouncement')
  assert.equal(await announcement.textContent(),he?'צירוף הקבצים בוטל.':'Attachment selection cancelled.')
  await page.evaluate(()=>window.finish())
  assert.ok(await send.isEnabled())
  assert.equal(await page.evaluate(()=>window.calls.length),2)
  await send.click()
  assert.deepEqual(await page.evaluate(()=>window.sent),[{text:draft,files:[{name:'existing.txt',text:'Existing text'}]}])
})

test('attachment progress counts positions in the admitted batch without claiming skipped files were read',async t=>{
  const {page}=await open(t)
  const result=await page.evaluate(()=>window.readWithProgress([
    new File([''],'empty.txt'),new File(['valid'],'second.txt'),new File(['duplicate'],'existing.txt'),
    new File(['more'],'last.txt'),new File(['overflow'],'overflow.txt')], [{name:'existing.txt',text:'Prior file'}]))
  assert.deepEqual(result.positions,[{name:'second.txt',position:2,total:4},{name:'last.txt',position:4,total:4}])
  assert.deepEqual(result.items.map(file=>file.name),['existing.txt','second.txt','last.txt'])
  assert.match(result.warning,/Extra files were skipped/)
})
