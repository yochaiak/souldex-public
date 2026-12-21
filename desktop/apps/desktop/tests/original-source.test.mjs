import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

let browser,script,css
before(async()=>{
  const entry='original-source'
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    logLevel:'error',plugins:[{name:entry,resolveId:id=>id===entry?'\0'+entry:undefined,
      load:id=>id==='\0'+entry?[
        "import '/src/styles.css'; import '/src/chat/Chat.css'",
        "import {createElement as h} from 'react'; import {createRoot} from 'react-dom/client'",
        "import {DataAnswer,DataView} from '/src/chat/DataView.tsx'",
        "const root=createRoot(document.querySelector('.sdThread'))",
        "window.render=props=>root.render(h('article',{className:'sdResponse'},",
        "h(DataAnswer,{...props,text:'[S1]'}),h(DataView,props)))",
        "window.render(window.props)"
      ].join('\n'):undefined}],
    build:{write:false,cssCodeSplit:false,rollupOptions:{input:entry,output:{format:'iife'}}}})
  script=output.find(r=>r.isEntry).code
  css=output.find(r=>r.fileName.endsWith('.css')).source
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

const owner='a'.repeat(32),version='b'.repeat(64)
const sources=[{id:'c'.repeat(32),version,files:2}]
const pdf={id:'t1',name:'note.pdf',location:'page 2 · +120',text:'Saved excerpt'}
const line={id:'t0',name:'note.txt',location:'line 3',text:'Saved excerpt'}
const receipt={plan:{kind:'search',group:[],metrics:[]},version,citations:[pdf],columns:[],rows:[],sources:[],
  warnings:[],parameters:[],sql:'',elapsedMs:1,limited:false,complete:true}

async function render(t,locale,d,mode='ok',refs=sources){
  const page=await browser.newPage({offline:true,viewport:{width:locale==='he'?320:900,height:720}})
  const errors=[]
  page.setDefaultTimeout(3000)
  page.on('request',r=>errors.push(r.url()))
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.setContent('<div class="sdChat" dir="'+(locale==='he'?'rtl':'ltr')+'"><div class="sdThread"></div></div>')
  await page.evaluate(({mode,...props})=>{
    window.props=props
    window.jobs=[]
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command,{message}){
      if(command!=='data')throw Error('Unexpected bridge command')
      window.jobs.push(message)
      if(message.op==='stop')return
      const attempt=window.jobs.filter(job=>job.op==='citation').length
      if(['busyThenOk','busyThenPending'].includes(mode)&&attempt===1)throw 'data_busy'
      if(mode==='pending'||mode==='busyThenPending')await new Promise(resolve=>{window.finish=resolve})
      if(mode==='changed')throw 'data_changed'
      if(mode==='unavailable')throw 'data_unavailable'
      const canvas=document.createElement('canvas')
      canvas.width=200
      canvas.height=400
      const preview=message.target.kind==='page'?{width:200,height:400,png:canvas.toDataURL().split(',')[1]}:
        {lines:['first','second','<img src="https://example.invalid">','fourth'].map((text,i)=>({text,number:i+1,before:false,after:false}))}
      if(mode==='bad')preview.png='https://example.invalid'
      return {target:message.target,version:props.d.version,name:props.d.citations[0].name,preview}
    }}
  },{mode,owner,sources:refs,d,locale})
  await page.addStyleTag({content:css})
  await page.addScriptTag({content:script})
  await page.locator('[data-reference=S1]').click()
  return page
}

for(const locale of ['he','en'])test('a user action requests just the bound PDF page in '+locale,async t=>{
  const page=await render(t,locale,receipt)
  assert.deepEqual(await page.evaluate(()=>window.jobs),[])
  const button=page.getByRole('button',{name:locale==='he'?'הצגת עמוד המקור':'View original page'})
  await button.click()
  const modal=page.locator('.sdOriginal')
  await modal.locator('img').waitFor()
  assert.equal(await modal.locator('img').evaluate(img=>img.naturalHeight),400)
  const [job]=await page.evaluate(()=>window.jobs)
  const {id,...request}=job
  assert.match(id,/^[0-9a-f]{32}$/)
  assert.deepEqual(request,{owner,sources:[sources[0].id],versions:[version],op:'citation',
    target:{kind:'page',slot:1,number:2,offset:0}})
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await modal.locator('[aria-pressed=false]').click()
  assert.equal(await modal.locator('[data-zoom=true]').count(),1)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert.ok(await button.evaluate(el=>el===document.activeElement))
})

test('grouped excerpts keep the original source page and grant scope distinct',async t=>{
  const citations=[pdf,{...pdf,id:'t0',location:'page 5'},{...pdf,location:'page 7'}]
  const page=await render(t,'en',{...receipt,citations})
  assert.equal(await page.locator('.sdDataDocument').count(),1)
  assert.deepEqual(await page.evaluate(()=>window.jobs),[])
  const excerpt=page.locator('[data-evidence=S3]')
  await excerpt.locator('summary').press('Enter')
  await excerpt.getByRole('button',{name:'View original page'}).click()
  await page.locator('.sdOriginal img').waitFor()
  const [{id,...request}]=await page.evaluate(()=>window.jobs)
  assert.deepEqual(request,{owner,sources:[sources[0].id],versions:[version],op:'citation',
    target:{kind:'page',slot:1,number:7,offset:0}})
})

test('decision source shows numbered plain text with inert markup and returns to the excerpt',async t=>{
  const page=await render(t,'he',{...receipt,decision:{values:[],formula:'x',files:2},citations:[line]})
  await page.locator('.sdOpenOriginal').click()
  const row=page.locator('.sdOriginal [aria-current=location]')
  assert.equal(await row.locator('bdi').textContent(),'3')
  assert.match(await row.locator('span').textContent(),/^<img/)
  assert.equal(await row.locator('img').count(),0)
  await page.keyboard.press('Escape')
  await page.locator('.sdOriginal').waitFor({state:'detached'})
  await page.locator('.sdSourceExcerpt').waitFor()
})

test('hostile slots, paths, unsupported types and stale scope never enable the action',async t=>{
  const citations=[{id:'t2'},{id:'t-1'},{id:'t0/1'},{name:'../note.pdf'},{name:'note.html'},{location:'page 0'},
    {location:'page 50001'},{location:'page 2../3'},{location:'page 1 · +9; open'}].map(x=>({...pdf,...x}))
  const page=await render(t,'en',{...receipt,citations})
  assert.equal(await page.locator('.sdOpenOriginal').count(),0)
  const stale=await render(t,'en',{...receipt,version:'d'.repeat(64)})
  assert.equal(await stale.locator('.sdOpenOriginal').count(),0)
  const live=await render(t,'en',receipt,'ok',[{...sources[0],live:true}])
  assert.equal(await live.locator('.sdOpenOriginal').count(),0)
})

test('changed grants and non-image replies leave the saved excerpt intact',async t=>{
  for(const mode of ['changed','bad']){
    const page=await render(t,'en',receipt,mode)
    await page.locator('.sdOpenOriginal').click()
    await page.locator('.sdOriginal [role=status]').filter({hasText:mode==='changed'?/source changed/:/saved excerpt/}).waitFor()
    assert.equal(await page.locator('.sdOriginal img').count(),0)
    assert.equal(await page.getByRole('button',{name:'Retry preview'}).count(),0)
    await page.getByRole('button',{name:'Back to saved excerpt'}).press('Enter')
    await page.locator('.sdOriginal').waitFor({state:'detached'})
    assert.equal(await page.locator('.sdDataPassages p').textContent(),pdf.text)
  }
})

test('aborting a pending preview stops its job and drops late results',async t=>{
  const page=await render(t,'en',receipt,'pending')
  await page.locator('.sdOpenOriginal').click()
  await page.locator('.sdOriginal').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.sdOriginal').waitFor({state:'detached'})
  const [job,stop]=await page.evaluate(()=>{window.finish();return window.jobs})
  assert.deepEqual(stop,{op:'stop',id:job.id,owner})
  assert.equal(await page.locator('.sdOriginal').count(),0)
})

for(const locale of ['he','en'])test('a transient original preview failure can retry the same scope in place in '+locale,async t=>{
  const he=locale==='he',page=await render(t,locale,he?{...receipt,decision:{values:[],formula:'x',files:2}}:receipt,'busyThenOk')
  const trigger=page.getByRole('button',{name:he?'הצגת עמוד המקור':'View original page'})
  await trigger.press('Enter')
  const modal=page.locator('.sdOriginal')
  await modal.getByRole('status').filter({hasText:he?/פעולה מקומית אחרת/:/Another local operation/}).waitFor()
  if(process.env.UX_SHOTS)await page.screenshot({path:process.env.UX_SHOTS+'/'+locale+'-preview-error.png'})
  const retry=modal.getByRole('button',{name:he?'ניסיון חוזר לתצוגה':'Retry preview'})
  const back=modal.getByRole('button',{name:he?'חזרה לקטע השמור':'Back to saved excerpt'})
  assert.ok(await retry.isVisible())
  assert.ok(await back.isVisible())
  assert.equal(await page.evaluate(()=>window.jobs.length),1)
  await retry.press('Enter')
  await modal.locator('img').waitFor()
  await modal.getByRole('status').filter({hasText:he?'תצוגת המקור מוכנה':'Original preview ready'}).waitFor({state:'attached'})
  const [first,second]=await page.evaluate(()=>window.jobs)
  assert.notEqual(first.id,second.id)
  const {id,...request}=first
  const {id:retryId,...sameRequest}=second
  assert.deepEqual(sameRequest,request)
  assert.ok(await modal.getByRole('button',{name:he?'סגירת התצוגה המקדימה':'Close preview'}).evaluate(el=>el===document.activeElement))
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert.ok(await trigger.evaluate(el=>el===document.activeElement))
})

test('a missing original-preview capability returns to the saved excerpt without inviting redundant retries',async t=>{
  const page=await render(t,'he',receipt,'unavailable')
  const trigger=page.locator('.sdOpenOriginal')
  await trigger.press('Enter')
  const modal=page.locator('.sdOriginal')
  await modal.getByRole('status').filter({hasText:/תצוגת המקור אינה זמינה/}).waitFor()
  assert.equal(await modal.getByRole('button',{name:'ניסיון חוזר לתצוגה'}).count(),0)
  await modal.getByRole('button',{name:'חזרה לקטע השמור'}).press('Enter')
  await modal.waitFor({state:'detached'})
  assert.equal(await page.locator('.sdDataPassages p').textContent(),pdf.text)
  assert.ok(await trigger.evaluate(el=>el===document.activeElement))
  assert.equal(await page.evaluate(()=>window.jobs.length),1)
})

test('closing during a retried preview cancels only the current job and leaves no late image',async t=>{
  const page=await render(t,'en',receipt,'busyThenPending')
  await page.locator('.sdOpenOriginal').click()
  const modal=page.locator('.sdOriginal')
  await modal.getByRole('button',{name:'Retry preview'}).click()
  await page.waitForFunction(()=>typeof window.finish==='function')
  assert.equal(await modal.getByRole('button',{name:'Retry preview'}).count(),0)
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  const [first,second,stop]=await page.evaluate(()=>{window.finish();return window.jobs})
  assert.notEqual(first.id,second.id)
  assert.deepEqual(stop,{op:'stop',id:second.id,owner})
  assert.equal(await page.locator('.sdOriginal img').count(),0)
})
