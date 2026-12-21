// Invoked by connector_schedule_http.py --browser against its disposable TLS fixtures.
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
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(8000)
  await page.goto(origin + '/workspace')
  await page.getByRole('button', {name: 'Sign in with your organization', exact: true}).click()
  await page.waitForURL(origin + '/workspace')

  const selector = page.locator('#source-selector')
  // A fresh verified connector observation may invalidate an in-progress
  // discovery. The next authenticated scope discovery uses the new epoch.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await selector.locator('option').filter({hasText: source}).waitFor({state: 'attached', timeout: 2500})
      await selector.selectOption({label: source})
      break
    } catch (error) {
      if (attempt === 2) throw error
      await page.reload()
    }
  }
  const labels = [
    ['Directory membership refresh', 'Source connector refresh'],
    ['רענון חברות בספרייה', 'רענון מחבר מקור'],
  ]
  const states = [
    /Last refresh succeeded|Refreshing/,
    /הרענון האחרון הצליח|מתבצע רענון/,
  ]
  const authorityLabels = ['Verified authority valid until', 'תוקף ההרשאה המאומתת']
  for (let language = 0; language < labels.length; language++) {
    if (language === 1) await page.getByRole('button', {name: 'עברית', exact: true}).click()
    assert.equal(await page.locator('html').getAttribute('dir'), language === 1 ? 'rtl' : 'ltr')
    for (const label of labels[language]) {
      const block = page.locator('section.stack').filter({has: page.getByRole('heading', {name: label, exact: true})})
      await block.waitFor({state: 'visible'})
      assert.match(await block.innerText(), states[language])
      const term = block.locator('dt').filter({hasText: authorityLabels[language]})
      assert.equal(await term.count(), 1)
      assert.notEqual((await term.locator('xpath=following-sibling::dd[1]').innerText()).trim(), '—')
    }
  }
  assert.deepEqual(errors, [])
  assert.doesNotMatch(await page.locator('body').innerText(), /private-unrelated-schedule|dir-token|src-token/)
  console.log('Verified live bilingual connector refresh scope in Chromium.')
} finally {
  await browser.close()
}
