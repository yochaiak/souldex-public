import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'

// Render the real UI with in-memory history and an empty background queue.
// Unexpected native actions, generation attempts and external requests fail.
let browser, assets
before(async()=>{
  const bundle=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',
    build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(item=>['/'+item.fileName,item.code??item.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?
    {executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
})
after(async()=>{await browser?.close()})

const pass={status:'pass',results:[{ok:true,actual:0},{ok:true,actual:false}]}
const fail={status:'fail',results:[{ok:false,actual:9},{ok:true,actual:false}]}
const checks={ok:true,kind:'tests',syntax:2,tests:1,errors:[]}

async function inspect(t,before,after,{he=false,report=checks,partial=false}={}){
  const page=await browser.newPage({viewport:{width:he?320:1380,height:820},locale:he?'he-IL':'en-US'})
  const attempts=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',error=>attempts.push(error.message))
  t.after(async()=>{
    const calls=await page.evaluate(()=>window.calls)
    await page.close()
    assert.deepEqual(attempts,[])
    assert.deepEqual(calls.filter(call=>call.id!=='studio.project_jobs').map(call=>call.id).sort(),['infer.models','studio.list'])
    const statusReads=calls.filter(call=>call.id==='studio.project_jobs')
    assert.ok(statusReads.length>0)
    for(const {message} of statusReads)assert.deepEqual(message,{op:'project_jobs',owner:'view',action:'status'})
  })
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){
      attempts.push(path)
      return route.abort()
    }
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  const behavior={path:'src/number.ts',exportName:'normalize',partial,
    cases:[{args:[-1],expected:0},{args:[{active:false},'שלום'],expected:false}],before,after}
  const first={id:'one',owner:'view',title:'Example',project:true,files:{'src/number.ts':'export const normalize = x => x'},checks:[]}
  const second={...first,id:'two',parent:first.id,report:{...report,behavior},
    files:{'src/number.ts':'export const normalize = x => Math.max(0, x)','README.md':'# Numbers'},
    activity:['Recorded activity for review.']}
  const chat={id:'view',title:'Example',project:true,selected:second.id,messages:[],versions:[first,second]}
  await page.addInitScript(({chat,he})=>{
    window.calls=[]
    localStorage.setItem('conversation',chat.id)
    localStorage.setItem('ui_language',he?'he':'en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,async invoke(command,{message}){
      const id=command+'.'+message.op
      window.calls.push({id,message})
      if(id==='studio.list')return [chat]
      if(id==='infer.models')return {models:['local']}
      if(id==='studio.project_jobs'&&message.owner===chat.id&&message.action==='status'&&Object.keys(message).length===3)
        return {enabled:false,paused:false,jobs:[],more:null}
      throw Error('Unexpected call')
    }}
  },{chat,he})
  await page.goto('http://localhost/')
  await page.getByRole('button',{name:he?'פרויקט':'Project',exact:true}).click()
  const revision=page.locator('.sdRevision')
  await revision.waitFor()
  assert.equal(await revision.locator('.sdReviewFiles button').count(),2)
  assert.equal(await page.locator('.sdPvDiff').count(),0)
  assert.doesNotMatch(await revision.innerText(),/KiB|sandbox|model examples|Harness|SOUL|דוגמאות מהמודל|Recorded activity/i)
  assert.equal(await revision.evaluate(el=>el.scrollWidth<=el.clientWidth),true)
  await page.getByRole('button',{name:he?'בדיקות':'Checks',exact:true}).click()
  const panel=page.locator('.sdBehavior').first()
  await panel.waitFor()
  assert.doesNotMatch(await page.locator('.sdPvChecks').innerText(),/model|sandbox|Harness|SOUL|מודל|Recorded activity|probe_|Tests? files?|src\/number\.ts/i)
  assert.equal(await page.locator('.sdProjectResult .sdCheckOutcome').first().isVisible(),false)
  assert.equal(await panel.locator('table').isVisible(),false)
  await panel.locator('summary').click()
  await panel.locator('table').waitFor()
  return {page,panel}
}

test('behavior evidence separates better model results from project checks',async t=>{
  const {panel,page}=await inspect(t,fail,pass,{report:{...checks,kind:'syntax',tests:0}})
  assert.equal(await panel.getAttribute('data-outcome'),'improved')
  assert.match(await panel.innerText(),/local model suggested/i)
  await page.locator('.sdProjectResult summary').click()
  assert.match(await page.locator('.sdCheckOutcome').innerText(),/Syntax only/)
  assert.deepEqual(await panel.locator('tbody tr').first().locator('code').allTextContents(),['[-1]','0','9','0'])
  assert.deepEqual(await panel.locator('tbody tr').last().locator('code').allTextContents(),
    ['[{"active":false},"שלום"]','false','false','false'])
})

test('behavior evidence requests review even when independent project tests pass',async t=>{
  const {panel,page}=await inspect(t,pass,fail)
  assert.equal(await panel.getAttribute('data-outcome'),'regressed')
  assert.match(await page.locator('.sdReviewHeading h2').innerText(),/attention/)
  assert.match(await page.locator('.sdProjectResult summary').innerText(),/Project tests passed/)
  await page.locator('.sdProjectResult summary').click()
  assert.equal(await page.locator('.sdCheckOutcome strong').textContent(),'Passed')
  assert.equal(await page.locator('.sdExampleAlert').isVisible(),true)
  assert.equal(await panel.locator('[data-ok=false]').count(),1)
})

test('behavior evidence distinguishes agreement on both versions from improvement',async t=>{
  const {panel}=await inspect(t,pass,pass)
  assert.equal(await panel.getAttribute('data-outcome'),'same')
  assert.match(await panel.innerText(),/Both versions matched/)
})

test('a partial set reports the number actually checked and explains omissions',async t=>{
  const {page,panel}=await inspect(t,fail,pass,{partial:true})
  assert.equal(await page.locator('.sdReviewHeading h2').innerText(),'Tests and 2 examples passed')
  assert.match(await panel.locator('summary').innerText(),/2 complete examples passed/)
  assert.match(await panel.innerText(),/suggestions were incomplete/)
})

test('review offers the exact file change and restores focus without asking for setup',async t=>{
  const {page}=await inspect(t,fail,pass,{report:{...checks,baseline:{...checks,ok:false,errors:['not ok 1 - Previous check failed']}}})
  const result=page.locator('.sdProjectResult')
  assert.match(await result.locator('summary').innerText(),/now pass/)
  await result.locator('summary').click()
  assert.deepEqual(await result.locator('strong').allTextContents(),['Passed','Failed'])
  await page.getByRole('button',{name:'Changes',exact:true}).click()
  const path=page.locator('.sdReviewFiles button').filter({hasText:'src/number.ts'})
  await path.click()
  assert.equal(await page.locator('[data-change=added] code').textContent(),'export const normalize = x => Math.max(0, x)')
  assert.equal(await page.locator('[data-change=removed] code').textContent(),'export const normalize = x => x')
  await page.getByRole('button',{name:'Back to changes'}).click()
  assert.equal(await path.evaluate(el=>el===document.activeElement),true)
  await page.locator('.sdReviewLink').click()
  await page.locator('.sdWorkDetails summary').click()
  await page.getByText('Recorded activity for review.').waitFor()
})

test('behavior evidence preserves review when neither version meets the examples',async t=>{
  const {panel}=await inspect(t,fail,fail)
  assert.equal(await panel.getAttribute('data-outcome'),'review')
  assert.equal(await panel.locator('[data-ok=false]').count(),2)
})

test('a failing project test stays prominent even when the suggested results improved',async t=>{
  const {page,panel}=await inspect(t,fail,pass,{report:{...checks,ok:false,errors:['Technical failure detail']}})
  assert.equal(await panel.getAttribute('data-outcome'),'improved')
  assert.equal(await page.locator('.sdReviewHeading h2').innerText(),'A check failed')
  assert.match(await page.locator('.sdProjectResult summary').innerText(),/tests failed/)
  assert.equal(await page.getByText('Technical failure detail').isVisible(),false)
  await page.locator('.sdProjectResult summary').click()
  assert.equal(await page.getByText('Technical failure detail').isVisible(),true)
  await page.getByRole('button',{name:'Changes',exact:true}).click()
  assert.match(await page.locator('.sdReviewLink').innerText(),/tests failed/)
})

for(const he of [false,true])test('saved Python unittest counts remain visible in the project review '+(he?'Hebrew':'English'),async t=>{
  const report={...checks,pythonTests:{files:1,discovered:3,started:3,passed:1,skipped:1,expectedFailures:1,
    unexpectedSuccesses:0,failures:0,errors:0,ok:true}}
  const {page}=await inspect(t,fail,pass,{he,report})
  await page.locator('.sdProjectResult summary').click()
  const receipt=page.locator('.sdCheckOutcome').getByText(he?/בדיקות Python unittest.*3 מתוך 3 הורצו.*1 עברו.*1 דולגו.*1 כישלונות צפויים/:
    /Python unittest.*3 of 3 started.*1 passed.*1 skipped.*1 expected failures/)
  await receipt.waitFor()
  assert.ok(await receipt.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})

test('behavior evidence hides error codes and shows no fabricated output on an unavailable check',async t=>{
  const {panel,page}=await inspect(t,pass,{status:'unavailable',error:'missing_module',results:[]},{he:true})
  assert.equal(await panel.getAttribute('data-outcome'),'unavailable')
  assert.equal(await page.locator('.sdExampleAlert').isVisible(),true)
  assert.equal(await panel.locator('td:last-child code').count(),0)
  assert.match(await panel.innerText(),/המודול אינו קיים/)
  assert.doesNotMatch(await panel.innerText(),/missing_module/)
})

test('behavior evidence shows unavailable outcomes in Hebrew on narrow screens',async t=>{
  const partial={status:'unavailable',results:[{ok:false,error:'probe_call'},{ok:true,actual:false}]}
  const {panel,page}=await inspect(t,partial,pass,{he:true,report:{...checks,kind:'none',tests:0,syntax:0,errors:['no_supported_files']}})
  assert.equal(await panel.getAttribute('data-outcome'),'unavailable')
  assert.match(await panel.innerText(),/הקריאה לפונקציה הסתיימה בשגיאה/)
  assert.doesNotMatch(await page.locator('.sdPvChecks').innerText(),/probe_call|no_supported_files/)
  assert.equal(await panel.locator('[data-ok=false]').count(),0)
  assert.equal(await panel.evaluate(el=>el.closest('[dir]').dir),'rtl')
  assert.equal(await page.locator('.sdPvChecks,.sdBehavior,.sdBehavior table').evaluateAll(els=>
    els.every(el=>el.scrollWidth<=el.clientWidth+1)),true)
})

test('passing new examples cannot conceal a changed result from an earlier edit',async t=>{
  const retained={path:'src/number.ts',exportName:'clamp',
    cases:[{args:[-3],expected:0}],before:{status:'pass',results:[{ok:true,actual:0}]},
    after:{status:'fail',results:[{ok:false,actual:-3}]}}
  const {page}=await inspect(t,fail,pass,{report:{...checks,retained:[retained]}})
  assert.match(await page.locator('.sdReviewHeading h2').innerText(),/attention/)
  assert.equal(await page.locator('.sdExampleAlert').isVisible(),true)
  const prior=page.locator('.sdBehavior').nth(1)
  assert.match(await prior.locator('summary').innerText(),/previous version changed/)
  await prior.locator('summary').click()
  assert.match(await prior.innerText(),/earlier edit/)
  assert.equal(await prior.locator('[data-ok=false]').count(),1)
})
