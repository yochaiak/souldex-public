import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let assets,browser
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch({headless:true,chromiumSandbox:true,
    ...(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})})
})
after(async()=>{await browser?.close()})

async function picker(t,he=false) {
  const page=await browser.newPage({viewport:{width:he?320:1280,height:720},
    locale:he?'he-IL':'en-US',offline:true,serviceWorkers:'block'})
  const unexpected=[]
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>unexpected.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(unexpected,[])})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){unexpected.push(path);return route.abort()}
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  await page.addInitScript(he=>{
    localStorage.setItem('ui_language',he?'he':'en')
    window.reads=[]
    window.calls=[]
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command,{message}){
      const id=command+'.'+message.op
      if(id==='studio.list')return []
      if(id==='infer.models')return {models:['local']}
      window.calls.push({id,message})
      if(id==='studio.commit'){
        if(window.retry){window.retry=false;throw Error('studio_write')}
        return {path:'disposable',matches:true}
      }
      if(id==='studio.save')return {rev:1}
      throw Error('Unexpected native action')
    }}
  },he)
  await page.goto('http://localhost/')
  await page.locator('input[type=file][data-project]').waitFor({state:'attached'})
  const select=async(entries,hold=false)=>page.evaluate(({entries,hold})=>{
    const input=document.querySelector('input[data-project]')
    const gate=hold?new Promise(resolve=>{window.release=resolve}):Promise.resolve()
    const files=Object.entries(entries).map(([path,text])=>{
      const file=new File([text],path.split('/').at(-1))
      Object.defineProperty(file,'webkitRelativePath',{value:'Guide/'+path})
      const read=file.arrayBuffer.bind(file)
      file.arrayBuffer=async()=>{window.reads.push(path);await gate;return read()}
      return file
    })
    Object.defineProperty(input,'files',{value:files,configurable:true})
    input.dispatchEvent(new Event('change',{bubbles:true}))
    delete input.files
  },{entries,hold})
  const dialog=page.locator('dialog.sdImport')
  const approve=dialog.getByRole('button',{name:he?'פתיחת עותק פרטי':'Open private copy'})
  return {page,select,dialog,approve}
}

test('preview reads locally, omits private content, allows edits and only copies reviewed bytes on approval',async t=>{
  const {page,select,dialog,approve}=await picker(t)
  const source='export const greeting="שלום"'
  await select({'src/welcome.js':source,'guide.md':'Draft','config.js':'password = "hidden-example"',
    '.env':'private-value','node_modules/more.js':'ignored','photo.jpg':'binary'})
  await dialog.getByText('Selected 2',{exact:false}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  assert.deepEqual(await page.evaluate(()=>window.reads.sort()),['config.js','guide.md','src/welcome.js'])
  assert.equal(await dialog.locator('input[type=checkbox]').first().isVisible(),false)
  await dialog.locator('.sdImportSkipped summary').click()
  assert.match(await dialog.innerText(),/Possible access key/)
  assert.doesNotMatch(await dialog.textContent(),/hidden-example|private-value|node_modules|\.env/)
  await dialog.locator('.sdImportReview summary').click()
  await dialog.getByRole('button',{name:'src/welcome.js'}).click()
  assert.equal(await dialog.locator('pre').innerText(),source)
  await dialog.getByRole('checkbox',{name:'guide.md'}).uncheck()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await page.evaluate(()=>window.retry=true)
  await approve.click()
  await dialog.getByRole('alert').waitFor()
  await approve.click()
  await dialog.waitFor({state:'detached'})
  const {calls,reads}=await page.evaluate(()=>({calls:window.calls,reads:window.reads}))
  assert.deepEqual(calls.map(x=>x.id),['studio.commit','studio.commit','studio.save'])
  for(const {message} of calls.slice(0,2))assert.deepEqual(message.files,{'src/welcome.js':source})
  assert.equal(reads.length,3)
})

test('Hebrew cancellation discards a pending read and a new folder needs one confirmation',async t=>{
  const {page,select,dialog,approve}=await picker(t,true)
  await select({'old.js':'first copy'},true)
  await dialog.locator('.sdImportCounts').waitFor()
  assert.equal(await approve.isEnabled(),false)
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  await select({'second.md':'תוכן חדש'})
  await page.evaluate(()=>window.release())
  await dialog.getByText('נבחרו 1',{exact:false}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await approve.click()
  await dialog.waitFor({state:'detached'})
  const calls=await page.evaluate(()=>window.calls)
  assert.deepEqual(calls.map(x=>x.id),['studio.commit','studio.save'])
  assert.deepEqual(calls[0].message.files,{'second.md':'תוכן חדש'})
})

test('Hebrew narrow-screen navigation creates a private seed with no external folder',async t=>{
  const {page}=await picker(t,true)
  await page.getByRole('button',{name:'הצגת חלונית השיחות'}).click()
  await page.getByRole('button',{name:'פרויקט קוד חדש',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'פרויקט קוד חדש'})
  const name='יומן מקומי'
  await dialog.getByRole('textbox',{name:'שם הפרויקט'}).fill(name)
  assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  assert.deepEqual(await page.evaluate(()=>window.calls),[])
  await dialog.getByRole('button',{name:'יצירת פרויקט',exact:true}).click()
  await dialog.waitFor({state:'detached'})
  const calls=await page.evaluate(()=>window.calls)
  assert.deepEqual(calls.map(x=>x.id),['studio.commit','studio.save'])
  assert.deepEqual(calls[0].message.files,{'README.md':'# '+name+'\n'})
})
