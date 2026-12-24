import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {build} from 'vite'

const app=fileURLToPath(new URL('../',import.meta.url))
let browser,assets
before(async()=>{
  const bundle=await build({root:app,configFile:false,logLevel:'error',build:{write:false,minify:false}})
  assets=new Map(bundle.output.map(a=>['/'+a.fileName,a.code??a.source]))
  browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN}:{channel:'chrome'})
})
after(async()=>{await browser?.close()})

const native=JSON.parse(readFileSync(join(app,'tests/fixtures/rules/debt-receipt.json')))
const grant={id:'a'.repeat(32),version:'b'.repeat(64),name:'debt-to-the-penny-2011.csv',files:1,bytes:4515,formats:{csv:1}}
/** The packaged renderer without a network. Only native commands are replaced. */
async function open(t,{he=false,width=1180,hold=false,records=new Map()}={}){
  const page=await browser.newPage({offline:true,viewport:{width,height:800}}),errors=[],sent=[]
  let release
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>errors.push(e.message))
  t.after(async()=>{await page.close();assert.deepEqual(errors,[])})
  await page.route('**/*',route=>{
    const u=new URL(route.request().url()),path=u.pathname==='/'?'/index.html':u.pathname
    if(u.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    const contentType=path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':'application/octet-stream'
    return route.fulfill({contentType,body:Buffer.from(assets.get(path))})
  })
  await page.exposeFunction('localCommand',async(command,m)=>{
    if(command==='data'){
      if(m.op==='pick'||m.op==='list')return [grant]
      if(m.op==='rules'){
        sent.push(m)
        // Reply even after Stop. The late answer must not appear.
        if(hold&&sent.length===1)await new Promise(resolve=>{release=resolve})
        return {...structuredClone(native),plan:m.plan,version:grant.version,elapsedMs:240,peakBytes:2**26}
      }
      if(m.op==='stop'){release?.();return null}
      if(m.op==='scratch'||m.op==='revoke')return {ok:true}
    }
    if(command==='studio'){
      if(m.op==='list')return [...records.values()]
      if(m.op==='permissions')return {mode:'auto',isolated:true}
      if(m.op==='capabilities')return {platform:'test',version:'1',tools:{memory:true,data:true,publicWeb:false}}
      if(m.op==='data_pressure')return {memoryPressure:'normal'}
      if(m.op==='save'){records.set(m.id,{...m.chat,rev:m.rev+1});return {rev:m.rev+1}}
    }
    if(command==='infer'&&m.op==='models')return {models:[]}
    errors.push(command+'.'+m?.op)
    throw Error('Unexpected command')
  })
  await page.addInitScript(locale=>{
    localStorage.setItem('ui_language',locale)
    window.isTauri=true
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message,events})=>{
      if(command==='context_state')return Promise.resolve({ok:false})
      if(command==='data'&&message.op==='rules')window.progress=frame=>events.onmessage(frame)
      return window.localCommand(command,message)
    }}
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copied=text}}})
  },he?'he':'en')
  await page.goto('http://localhost/')
  const button=name=>page.getByRole('button',{name,exact:true}),responses=page.locator('.sdResponse')
  const pick=async()=>{
    await button(he?'ניתוח נתונים':'Analyze data').click()
    await button(he?'בחירת קבצים או תיקיות':'Choose files or folders').click()
    await page.locator('.sdDataChips').waitFor()
  }
  const start=async text=>{
    await page.locator('.sdComposer textarea').fill(text)
    await button(he?'שליחת הודעה':'Send message').click()
  }
  const ask=async text=>{
    const i=await responses.count()
    await start(text)
    await page.locator('.sdResponse[aria-busy=false]').nth(i).waitFor()
    return responses.nth(i)
  }
  return {page,button,pick,start,ask,sent,responses,records}
}

test('the rule, the rows that disagree and what was checked are on the page',async t=>{
  const {page,pick,ask,sent}=await open(t)
  await pick()
  const reply=await ask("Check this table for rows that don't add up"),panel=reply.locator('.sdRulePanel')
  assert.deepEqual([sent.length,sent[0].plan.kind,sent[0].versions],[1,'rules',[grant.version]])
  assert.equal(await reply.locator('.sdRuleFormula').first().textContent(),'tot_pub_debt_out_amt = debt_held_public_amt + intragov_hold_amt')
  assert.match(await reply.locator('.sdRules').innerText(),/39 of 40 rows follow it\.[^]*Any other fixed weights for these columns fit at most 3 rows\./u)
  const table=panel.locator('table').first()
  assert.deepEqual(await table.locator('th').allInnerTexts(),['Row','record_date','tot_pub_debt_out_amt D','Rule gives','Difference','debt_held_public_amt B','intragov_hold_amt C'])
  assert.deepEqual(await table.locator('tbody td').allInnerTexts(),['22','2011-02-01','14,109,842,878,903.50','14,109,842,878,903.53','-0.03','9,482,575,172,379.45','4,627,267,706,524.08'])
  // A copy goes to a spreadsheet, so it has plain numbers.
  await panel.getByRole('button',{name:'Copy these rows'}).click()
  assert.match(await page.evaluate(()=>window.copied),/22\t2011-02-01\t14109842878903\.5\t14109842878903\.53\t-0\.03/u)
  const proof=panel.locator('.sdDataProof')
  assert.equal(await proof.getAttribute('open'),null)
  await proof.locator('summary').click()
  const text=await proof.innerText()
  for(const part of ['Rows checked','Combinations of columns tested','Columns compared · 4','src_line_nbr (one value in every row)','calculated again by separate code'])assert.ok(text.includes(part),part)
})

test('a narrow Hebrew window keeps formulas readable and does not scroll sideways',async t=>{
  const {page,pick,ask}=await open(t,{he:true,width:340})
  await pick()
  const reply=await ask('בדוק אם יש בטבלה שורות שלא מסתדרות')
  assert.equal(await reply.locator('.sdRules').getAttribute('dir'),'rtl')
  assert.equal(await reply.locator('.sdRuleFormula').first().getAttribute('dir'),'ltr')
  assert.match(await reply.locator('.sdRules').innerText(),/^שורה אחת ב־/u)
  await reply.locator('.sdDataProof>summary').click()
  assert.match(await reply.locator('.sdDataProof').innerText(),/עמודות שלא נבדקו/u)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const wide=await reply.locator('.sdDataTable').evaluateAll(list=>list.map(e=>e.getBoundingClientRect()).every(r=>r.left>=0&&r.right<=innerWidth))
  assert.ok(wide)
})

test('progress is visible, Stop drops the late answer and the check can be repeated',async t=>{
  const {page,button,pick,start,ask,sent,responses}=await open(t,{hold:true})
  await pick()
  await start("Check this table for rows that don't add up")
  await page.waitForFunction(()=>window.progress)
  await page.evaluate(()=>window.progress({phase:'rules_search',current:300,total:1200}))
  await page.getByText('25%').first().waitFor()
  await page.getByText('Comparing columns').first().waitFor()
  await button('Stop generating').click()
  await page.locator('.sdResponse[aria-busy=false]').first().waitFor()
  assert.doesNotMatch(await responses.first().innerText(),/tot_pub_debt_out_amt/u)
  const again=await ask('check again')
  assert.match(await again.innerText(),/1 row in/u)
  assert.equal(sent.length,2)
  assert.deepEqual(sent[1].plan.rules,sent[0].plan.rules)
})

test('a reopened chat shows the check only while its numbers still agree',async t=>{
  const {page,pick,ask,records}=await open(t)
  await pick()
  await ask("Check this table for rows that don't add up")
  await page.waitForTimeout(400)
  const [id,chat]=[...records][0]
  const reopen=async change=>{
    const copy=structuredClone(chat)
    change(copy.messages.at(-1))
    const next=await open(t,{records:new Map([[id,copy]])})
    await next.page.locator('.sdResponse').first().waitFor().catch(()=>next.page.getByText(copy.title,{exact:true}).first().click())
    await next.page.locator('.sdResponse').first().waitFor()
    return next.page.locator('.sdResponse').first().innerText()
  }
  assert.match(await reopen(()=>{}),/The difference is -0\.03\./u)
  const damaged=await reopen(m=>{m.data.verification.rules.rules[0].rows[0].expected='14109842878903.6'})
  assert.match(damaged,/The saved check is not consistent\. Ask to check the table again\./u)
  assert.doesNotMatch(damaged,/14,109,842/u)
})
