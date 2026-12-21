// Invoked by model_planning_http.py --browser with disposable approved TLS inference and OAuth fixtures.
import assert from 'node:assert/strict'
import {chromium} from '../../../apps/desktop/node_modules/playwright/index.mjs'
const [origin, source] = process.argv.slice(2)
assert.equal(new URL(origin).hostname, '127.0.0.1')
const browser = await chromium.launch(process.env.CHROMIUM_BIN
  ? {executablePath: process.env.CHROMIUM_BIN, headless: true}
  : {channel: 'chrome', headless: true, args: ['--disable-background-networking']})
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 900}})
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort())
  const page = await context.newPage()
  const issues = [], requests = []
  page.on('pageerror', error => issues.push(error.message))
  page.on('request', request => {
    if (request.url().startsWith(origin + '/v1/') && request.method() === 'POST') {
      assert.ok(request.headers()['x-souldex-csrf'])
      assert.ok(!request.headers().authorization)
      requests.push(new URL(request.url()).pathname)
    }
  })
  page.setDefaultTimeout(20000)
  await page.goto(origin + '/workspace')
  await page.getByRole('button', {name: 'Sign in with your organization', exact: true}).click()
  await page.waitForURL(origin + '/workspace')
  await page.locator('#source-selector option').filter({hasText: source}).waitFor({state: 'attached'})
  await page.locator('#source-selector').selectOption({label: source})
  const catalog = page.waitForResponse(response => response.url() === origin + '/v1/metrics/list')
  await page.locator('#nav-investigation').click()
  assert.equal((await catalog).status(), 200)
  async function prepare(question) {
    await page.locator('#investigation-question').fill(question)
    const pending = page.waitForResponse(response => response.url() === origin + '/v1/planning/preview')
    await page.locator('#investigation-prepare').click()
    const response = await pending
    assert.equal(response.status(), 200)
    return response.json()
  }
  const foreign = await prepare("Compare USD commitments for 2024 and 2025 using another workspace's ledger.")
  assert.equal(foreign.clarification_reason, 'scope_unsupported')
  await page.getByText('This investigation uses the selected authorized source. Select the intended workspace and source, then prepare a new plan.', {exact: true}).waitFor()
  assert.equal(await page.locator('#investigation-plan').count(), 0)
  const first = await prepare('Please profile the quality of this source')
  assert.deepEqual(first.plan, {kind: 'profile'})
  const plan = page.locator('#investigation-plan')
  await plan.waitFor({state: 'visible'})
  assert.match(await plan.innerText(), /Model-assisted preview/)
  assert.ok(!requests.includes('/v1/investigations/run'), 'unconfirmed model preview executed')
  await page.getByRole('button', {name: 'עברית', exact: true}).click()
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')
  const foreignHebrew = await prepare('השווה מידע ממקור אחר')
  assert.equal(foreignHebrew.clarification_reason, 'scope_unsupported')
  await page.getByText('חקירה זו משתמשת במקור המורשה שנבחר. בחרו את סביבת העבודה והמקור המבוקשים והכינו תוכנית חדשה.', {exact: true}).waitFor()
  assert.equal(await page.locator('#investigation-plan').count(), 0)
  const second = await prepare('השווה הוצאה בפועל בין 2024 ו-2025')
  assert.deepEqual(second.plan, {kind: 'compare_metric', metric_id: 'approved-expenditure', metric_version: 1, periods: ['2024', '2025']})
  await plan.waitFor({state: 'visible'})
  assert.match(await plan.innerText(), /תצוגה בעזרת מודל/)
  assert.match(await plan.innerText(), /2024/)
  assert.match(await plan.innerText(), /2025/)
  assert.ok(!requests.includes('/v1/investigations/run'), 'model preview bypassed confirmation')
  const confirmed = page.waitForResponse(response => response.url() === origin + '/v1/investigations/run', {timeout: 60000})
  await page.locator('#investigation-run').click()
  const response = await confirmed
  assert.equal(response.status(), 200)
  const result = await response.json()
  assert.equal(result.investigation_id, second.scope.plan_id)
  assert.deepEqual(result.finance.map(item => item.result.sum), ['90.125000000000', '9007199254740985.999999999999'])
  await page.locator('#investigation-result').waitFor({state: 'visible'})
  assert.match(await page.locator('#investigation-result').innerText(), /החקירה אומתה/)
  assert.deepEqual(issues, [])
  assert.doesNotMatch(await page.locator('body').innerText(), /private-hidden-metric|private-source-row-marker|private-fixture-inference-bearer/)
  console.log('Verified live English/Hebrew model plan previews and separately confirmed exact financial execution in Chromium.')
} finally {
  await browser.close()
}
