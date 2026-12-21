// Actual trusted private HTTPS OAuth fixture; its ephemeral certificates are
// verified by the Python transport tests and gateway's pinned CA.
import assert from 'node:assert/strict'
import {chromium} from '../../../apps/desktop/node_modules/playwright/index.mjs'
const [origin,source,metricName]=process.argv.slice(2)
assert.equal(new URL(origin).hostname,'127.0.0.1')
assert.equal(new URL(origin).protocol,'https:')
const browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN,headless:true}:
  {channel:'chrome',headless:true,args:['--disable-background-networking']})
try{
  const context=await browser.newContext({viewport:{width:1280,height:900},ignoreHTTPSErrors:true})
  await context.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort())
  const page=await context.newPage(),errors=[],requests=[]
  page.setDefaultTimeout(20000)
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',request=>{
    if(request.url().startsWith(origin+'/v1/')&&request.method()==='POST'){
      assert.ok(request.headers()['x-souldex-csrf']);assert.ok(!request.headers().authorization)
      requests.push(new URL(request.url()).pathname)
    }
  })
  await page.goto(origin+'/workspace')
  await page.getByRole('button',{name:'Sign in with your organization',exact:true}).click()
  await page.waitForURL(origin+'/workspace')
  const choose=async()=>{
    await page.locator('#source-selector option').filter({hasText:source}).waitFor({state:'attached'})
    await page.locator('#source-selector').selectOption({label:source})
  }
  await choose()
  const catalog=page.waitForResponse(response=>response.url()===origin+'/v1/metrics/list')
  await page.locator('#nav-investigation').click();assert.equal((await catalog).status(),200)
  await page.locator('#investigation-question').fill(`Compare ${metricName} 2024 and 2025`)
  await page.locator('#investigation-prepare').click()
  await page.locator('#investigation-preview').click()
  await page.locator('#investigation-plan').waitFor()
  assert.ok(!requests.includes('/v1/comparison-tasks/submit')&&!requests.includes('/v1/investigations/run'),'work started without confirmation')
  const pending=page.waitForResponse(response=>response.url()===origin+'/v1/comparison-tasks/submit')
  await page.locator('#saved-task-submit').click()
  const response=await pending;assert.equal(response.status(),200)
  const submitted=await response.json(),id=submitted.request.investigation_id
  assert.equal(submitted.state,'queued')
  await page.getByRole('heading',{name:'Saved comparison tasks',exact:true}).waitFor()
  await page.locator('#saved-task-open-report').waitFor({timeout:60000})
  async function openReport(){
    const pending=page.waitForResponse(response=>response.url()===origin+'/v1/comparison-tasks/report')
    await page.locator('#saved-task-open-report').click()
    const response=await pending;assert.equal(response.status(),200);const report=await response.json()
    await page.locator('#saved-task-report').waitFor()
    assert.equal(report.task.request.investigation_id,id)
    assert.deepEqual(report.investigation.finance.map(item=>item.result.sum),['90.125000000000','9007199254740985.999999999999'])
    return report.report_sha256
  }
  const digest=await openReport()
  await page.getByRole('button',{name:'עברית',exact:true}).click()
  assert.equal(await page.locator('html').getAttribute('dir'),'rtl')
  assert.match(await page.locator('#saved-task-report').innerText(),/דוח|קבלה/)
  await page.reload();await choose()
  await page.locator('#nav-saved-tasks').click()
  await page.locator('#saved-task-'+id).click()
  await page.locator('#saved-task-open-report').waitFor()
  assert.equal(await openReport(),digest,'reopened report changed digest')
  assert.equal(requests.filter(path=>path==='/v1/comparison-tasks/submit').length,1,'reopen repeated confirmation')
  assert.ok(!requests.includes('/v1/investigations/run'),'saved-task flow bypassed background executor')
  assert.deepEqual(errors,[])
  assert.doesNotMatch(await page.locator('body').innerText(),/private-key-A|private-row-marker/)
  console.log('Verified saved comparison confirmation, durable status, exact Hebrew/English report and authenticated browser reopen through HTTPS.')
}finally{await browser.close()}
